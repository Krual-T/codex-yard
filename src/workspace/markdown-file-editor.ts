import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { MarkdownConfig } from '@lezer/markdown';
import type { TokensList } from 'marked';
import { lexMarkdownFile } from './output-files.ts';

// Keep the Markdown as the document. Decorations change its presentation only;
// editing a cell, switching modes and undo never serialize the file through HTML.
export const fileMath: MarkdownConfig = {
  defineNodes: ['FileMath', 'FileInlineHTML'],
  parseInline: [{ name: 'FileInlineHTML', before: 'HTMLTag', parse(context, next, position) {
    if (next !== 60) return -1;
    const text = context.slice(position, Math.min(context.end, position + 16_384));
    const match = /^<(sup|sub|kbd|mark|b|i|u|s|strong|em)(?:\s[^>]*)?>[^\n]*?<\/\1\s*>/i.exec(text) ?? /^<br\s*\/?>/i.exec(text);
    return match ? context.addElement(context.elt('FileInlineHTML', position, position + match[0].length)) : -1;
  } }, { name: 'FileMath', before: 'Escape', parse(context, next, position) {
    if (next !== 36 && next !== 92) return -1;
    const text = context.slice(position, Math.min(context.end, position + 16_384));
    const match = /^(?:\$\$[\s\S]+?\$\$|\$(?!\s)[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/.exec(text);
    return match ? context.addElement(context.elt('FileMath', position, position + match[0].length)) : -1;
  } }],
};

export type FilePreviewMount = (source: string, metadata: boolean, inline: boolean, references?: TokensList['links']) => { node: HTMLElement; release(): void };
const previewCleanup = new WeakMap<HTMLElement, () => void>();
type References = { links: TokensList['links']; key: string };
const referenceCache = new WeakMap<Text, References>();
function references(doc: Text) {
  let value = referenceCache.get(doc);
  if (!value) {
    const links = lexMarkdownFile(doc.sliceString(0, Math.min(doc.length, 65_536))).links;
    value = { links, key: JSON.stringify(links) }; referenceCache.set(doc, value);
  }
  return value;
}

class PreviewWidget extends WidgetType {
  readonly source: string;
  readonly metadata: boolean;
  readonly inline: boolean;
  readonly mount: FilePreviewMount;
  readonly references?: References;
  constructor(source: string, metadata: boolean, inline: boolean, mount: FilePreviewMount, references?: References) {
    super(); this.source = source; this.metadata = metadata; this.inline = inline; this.mount = mount;
    this.references = references;
  }
  eq(other: PreviewWidget) { return this.source === other.source && this.metadata === other.metadata && this.inline === other.inline && this.references?.key === other.references?.key; }
  toDOM(view: EditorView) {
    const { node, release } = this.mount(this.source, this.metadata, this.inline, this.references?.links);
    // Images, formulae and diagrams can finish after CodeMirror measured them.
    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(node);
    previewCleanup.set(node, () => { observer.disconnect(); release(); });
    return node;
  }
  destroy(node: HTMLElement) { previewCleanup.get(node)?.(); previewCleanup.delete(node); }
  ignoreEvent(event: Event) {
    return event.target instanceof Element && !!event.target.closest('a, button, summary, input, [role=button]');
  }
}

const presentation = StateEffect.define<{ from: number; to: number; focused: boolean }>();
const hidden = Decoration.replace({});
const marker = (name: string, parent: string) => name === 'HeaderMark' || name === 'EmphasisMark'
  || name === 'StrikethroughMark' || name === 'CodeMark' && parent === 'InlineCode'
  || (name === 'LinkMark' || name === 'URL' || name === 'LinkTitle') && parent === 'Link'
  || name === 'LinkMark' && parent === 'Autolink';

function intersectsSelection(state: EditorState, node: SyntaxNode, focused: boolean) {
  return focused && state.selection.ranges.some(range => range.empty
    ? range.head >= node.from && range.head <= node.to : range.from < node.to && range.to > node.from);
}

function decorate(state: EditorState, from: number, to: number, focused: boolean, mount: FilePreviewMount) {
  const decorations: Range<Decoration>[] = [];
  const doc = state.doc;
  const addLine = (position: number, name: string, attributes?: Record<string, string>) =>
    decorations.push(Decoration.line({ class: name, attributes }).range(doc.lineAt(position).from));
  const widget = (node: { from: number; to: number }, block: boolean, metadata = false, refs?: References) =>
    decorations.push(Decoration.replace({ widget: new PreviewWidget(state.sliceDoc(node.from, node.to), metadata, !block, mount, refs), block })
      .range(node.from, node.to));
  // Frontmatter stays in the document and becomes editable when selected.
  const front = /^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(doc.sliceString(0, Math.min(doc.length, 65_536)));
  const frontEnd = front?.[0].length ?? 0;
  const frontActive = focused && state.selection.ranges.some(range => range.from <= frontEnd && range.to >= 0);
  if (frontEnd && !frontActive && from < frontEnd) widget({ from: 0, to: frontEnd - (front![0].endsWith('\n') ? 1 : 0) }, true, true);
  syntaxTree(state).iterate({ from, to, enter(reference) {
    const node = reference.node, name = node.name, parent = node.parent;
    if (frontEnd && !frontActive && node.to <= frontEnd) return false;
    if (name === 'HTMLBlock' && !intersectsSelection(state, node, focused)) { widget(node, true); return false; }
    if (name === 'FencedCode') {
      const info = node.getChild('CodeInfo'), language = info ? state.sliceDoc(info.from, info.to).trim().split(/\s/)[0] : '';
      if (/^(?:mermaid|mmd|math|html)$/i.test(language) && node.getChildren('CodeMark').length === 2 && !intersectsSelection(state, node, focused)) {
        widget(node, true); return false;
      }
      for (let line = doc.lineAt(Math.max(node.from, from)).number; line <= doc.lineAt(Math.min(node.to, to)).number; line++) {
        addLine(doc.line(line).from, 'yard-md-code');
      }
    }
    if (/^(?:ATXHeading|SetextHeading)[1-6]$/.test(name)) {
      const level = name.slice(-1);
      addLine(node.from, 'yard-md-heading yard-md-h' + level, { role: 'heading', 'aria-level': level });
    }
    if (name === 'Blockquote') {
      for (let line = doc.lineAt(Math.max(from, node.from)).number; line <= doc.lineAt(Math.min(to, node.to)).number; line++)
        addLine(doc.line(line).from, 'yard-md-quote');
    }
    if (name === 'HorizontalRule') { addLine(node.from, 'yard-md-rule'); decorations.push(hidden.range(node.from, node.to)); return false; }
    if (name === 'QuoteMark') {
      decorations.push(hidden.range(node.from, node.to + (doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0)));
    }
    if (name === 'TableHeader' || name === 'TableRow') addLine(node.from,
      'yard-md-table-row' + (name === 'TableHeader' ? ' yard-md-table-header' : ''));
    if (name === 'TableCell') decorations.push(Decoration.mark({ class: 'yard-md-table-cell' }).range(node.from, node.to));
    if (name === 'TableDelimiter') {
      if (parent?.name === 'Table') addLine(node.from, 'yard-md-table-divider');
      decorations.push(hidden.range(node.from, node.to));
    }
    if (name === 'Link' || name === 'Autolink') {
      const url = node.getChild('URL');
      if (url) decorations.push(Decoration.mark({ class: 'yard-md-link', attributes: {
        'data-md-href': state.sliceDoc(url.from, url.to), title: state.sliceDoc(url.from, url.to), role: 'link',
      } }).range(node.from, node.to));
    }
    if ((name === 'FileMath' || name === 'FileInlineHTML' || name === 'Image' || name === 'Entity' || name === 'Superscript' || name === 'Subscript')
      && !intersectsSelection(state, node, focused)) {
      widget(node, false, false, name === 'Image' && !node.getChild('URL') ? references(doc) : undefined); return false;
    }
    if (parent && marker(name, parent.name) && !intersectsSelection(state, name === 'HeaderMark' ? node : parent, focused)) {
      const end = node.to + (name === 'HeaderMark' && doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0);
      decorations.push(hidden.range(node.from, end));
    }
  } });
  return Decoration.set(decorations, true);
}

export function renderedMarkdown(mount: FilePreviewMount) {
  const field = StateField.define<{ from: number; to: number; focused: boolean; tree: ReturnType<typeof syntaxTree>; decorations: DecorationSet }>({
    create(state) {
      const to = Math.min(state.doc.length, 12_000);
      return { from: 0, to, focused: false, tree: syntaxTree(state), decorations: decorate(state, 0, to, false, mount) };
    },
    update(value, transaction) {
      let next = value;
      for (const effect of transaction.effects) if (effect.is(presentation)) next = { ...next, ...effect.value };
      if (next !== value || transaction.docChanged || transaction.selection || value.tree !== syntaxTree(transaction.state)) {
        const from = Math.min(next.from, transaction.state.doc.length), to = Math.min(next.to, transaction.state.doc.length);
        return { ...next, from, to, tree: syntaxTree(transaction.state), decorations: decorate(transaction.state, from, to, next.focused, mount) };
      }
      return value;
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  });
  const viewport = ViewPlugin.define(view => {
    let disposed = false, pending = false;
    const publish = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (disposed) return;
        const value = view.state.field(field), from = Math.max(0, view.viewport.from - 2000), to = Math.min(view.state.doc.length, view.viewport.to + 2000);
        if (value.from !== from || value.to !== to || value.focused !== view.hasFocus)
          view.dispatch({ effects: presentation.of({ from, to, focused: view.hasFocus }) });
      });
    };
    publish();
    return { update(update) { if (update.viewportChanged || update.focusChanged) publish(); }, destroy() { disposed = true; } };
  });
  return [field, viewport];
}
