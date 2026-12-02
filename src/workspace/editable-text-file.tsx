import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { defaultHighlightStyle, HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { gotoLine, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Transaction, type Text } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { GFM, Subscript, Superscript } from '@lezer/markdown';
import type { Token, TokensList } from 'marked';
import { Copy, MessageSquarePlus } from 'lucide-react';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { previewLimit } from '../native/file-limits.ts';
import { writeClipboardText } from '../native/browser-clipboard.ts';
import { useFileContextMenu } from './file-context-menu.tsx';
import { quoteFileSelection, useComposerContext } from './composer-context.tsx';
import { referenceMarkup } from './composer-references.ts';
import { fileMath, renderedMarkdown } from './markdown-file-editor.ts';
import { MarkdownMetadata } from './markdown-document.tsx';
import { MarkdownFileBlocks, WorkspaceOutputLinks } from './message-markdown.tsx';
import { lexMarkdownFile } from './output-files.ts';
import { fileFromLink, outputFileUrl, type OutputFile } from './output-types.ts';
import { failureText } from './page-controls.tsx';
import { downloadWorkspaceBytes, saveWorkspaceFile, workspaceBytesBase64 } from './save-workspace-file.ts';
import type { FileDraftStatus, FileSave } from './workspace-file-edits.tsx';
import './composer-context.css';

type Source = { doc: Text; revision: string; bom: boolean; newline: string };
type Preview = { node: HTMLElement; source: string; metadata: boolean; inline: boolean; active: boolean; host?: HTMLElement; references?: string; tokens: Token[] };
const emphasis = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '600' }, { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono-default), monospace', fontSize: 'var(--yard-code-size, 13px)' },
]);

export default function EditableTextFile({ file, hostId, root, sourceMode, focusRequest, onStatus, fallback }: {
  file: OutputFile; hostId: string; root: string; sourceMode: boolean; focusRequest?: object;
  onStatus(status: FileDraftStatus, save?: FileSave): void; fallback?: ReactNode;
}) {
  const markdownFile = /\.(md|markdown)$/i.test(file.name);
  const links = useContext(WorkspaceOutputLinks), contextMenu = useFileContextMenu();
  const mount = useRef<HTMLDivElement>(null), editor = useRef<EditorView>(null), source = useRef<Source>(undefined);
  const mode = useRef(new Compartment()), language = useRef(new Compartment()), writable = useRef(new Compartment());
  const [loading, setLoading] = useState(true), [partial, setPartial] = useState(false), [uneditable, setUneditable] = useState(false);
  const [error, setError] = useState(''), [status, setStatus] = useState<FileDraftStatus>('clean');
  const [hasSelection, setHasSelection] = useState(false);
  const composer = useComposerContext();
  const [previews, setPreviews] = useState<Preview[]>([]);
  const previewCache = useRef<Preview[]>([]);
  const previewParking = useRef<HTMLDivElement>(null);
  const currentMode = useRef(sourceMode); currentMode.current = sourceMode;
  const report = useRef(onStatus); report.current = onStatus;
  const save = useRef<FileSave>(async () => true), loadFull = useRef<() => Promise<void> | void>(() => {});
  const focusAfterLoad = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined), saving = useRef<Promise<boolean>>(undefined);
  const paused = useRef(false), alive = useRef(false);
  const dirty = () => !!source.current && !!editor.current && !source.current.doc.eq(editor.current.state.doc);
  const encoded = (doc: Text) => {
    const text = doc.toString(), original = source.current!;
    return new TextEncoder().encode((original.bom ? '\uFEFF' : '') + (original.newline === '\n' ? text : text.replaceAll('\n', original.newline)));
  };
  const preview = useCallback((source: string, metadata: boolean, inline: boolean, references?: TokensList['links']) => {
    const move = (parent: HTMLElement, node: HTMLElement) => {
      // Match the MCP app's persistent portal placement: moving between connected
      // parents preserves iframe JS and MessagePorts across source/preview modes.
      const moveBefore = (parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void }).moveBefore;
      if (moveBefore && node.isConnected) moveBefore.call(parent, node, null); else parent.appendChild(node);
    };
    const referenceKey = references && JSON.stringify(references);
    let item = previewCache.current.find(value => !value.active && value.source === source && value.metadata === metadata && value.inline === inline && value.references === referenceKey);
    if (!item) {
      const node = document.createElement(inline ? 'span' : 'div');
      item = { node, source, metadata, inline, active: true, references: referenceKey, tokens: metadata ? [] : lexMarkdownFile(source, references) };
      previewParking.current!.appendChild(node);
      previewCache.current.push(item);
      queueMicrotask(() => { if (alive.current) setPreviews([...previewCache.current]); });
    }
    item.active = true;
    const entry = item;
    const host = document.createElement(inline ? 'span' : 'div');
    host.className = 'yard-file-rendered-widget' + (inline ? ' yard-file-rendered-inline' : '');
    entry.host = host;
    queueMicrotask(() => { if (alive.current && entry.active && entry.host === host && host.isConnected) move(host, entry.node); });
    return { node: host, release() {
      entry.active = false;
      if (previewParking.current && entry.node.parentElement === host) move(previewParking.current, entry.node);
      entry.host = undefined;
      queueMicrotask(() => {
        if (!alive.current || currentMode.current || entry.active) return;
        previewCache.current = previewCache.current.filter(value => value !== entry);
        entry.node.remove();
        setPreviews([...previewCache.current]);
      });
    } };
  }, []);
  const rich = useCallback(() => currentMode.current || !markdownFile ? [] : [renderedMarkdown(preview), syntaxHighlighting(emphasis)], [markdownFile, preview]);

  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    let fetching: Promise<void> | undefined;
    const updateStatus = () => {
      const value = saving.current ? 'saving' : dirty() ? 'dirty' : 'clean';
      if (alive.current) setStatus(value);
      report.current(value, save.current);
    };
    const schedule = () => {
      clearTimeout(timer.current);
      if (dirty() && !paused.current) timer.current = setTimeout(() => { void save.current(); }, 3000);
    };
    const saveOnce = async () => {
      if (!dirty()) return true;
      const original = source.current!, doc = editor.current!.state.doc, bytes = encoded(doc);
      if (bytes.length > previewLimit) { setError('This file exceeds the 10 MiB editing limit.'); paused.current = true; return false; }
      try {
        const { revision } = await saveWorkspaceFile({ hostId, path: file.path, base64: workspaceBytesBase64(bytes), expectedRevision: original.revision });
        source.current = { ...original, revision, doc };
        paused.current = false;
        if (alive.current) setError('');
        return true;
      } catch (error) {
        paused.current = true;
        if (alive.current) setError(failureText(error));
        return false;
      }
    };
    save.current = async () => {
      clearTimeout(timer.current);
      // Allow more typing during a write; the next write uses the returned revision.
      if (saving.current && !await saving.current) return false;
      while (dirty()) {
        if (saving.current) { if (!await saving.current) return false; continue; }
        const pending = saveOnce();
        saving.current = pending; updateStatus();
        const ok = await pending;
        saving.current = undefined; updateStatus();
        if (!ok) return false;
      }
      return true;
    };
    const install = (text: string, complete: boolean, revision?: string, bom = false, newline = '\n') => {
      if (abort.signal.aborted) return;
      let view = editor.current;
      if (!view) {
        view = new EditorView({ parent: mount.current!, state: EditorState.create({ doc: text, extensions: [
          history(), drawSelection(), EditorView.lineWrapping, search({ top: true }),
          keymap.of([{ key: 'Mod-s', run: () => { void save.current(); return true; } }, { key: 'Mod-g', run: gotoLine }, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          EditorView.contentAttributes.of({ role: 'textbox', 'aria-label': 'File contents', 'aria-multiline': 'true', spellcheck: 'false' }),
          language.current.of(markdownFile ? markdown({ extensions: [GFM, Subscript, Superscript, fileMath], codeLanguages: languages }) : []),
          mode.current.of(rich()), writable.current.of([EditorState.readOnly.of(!complete), EditorView.editable.of(complete)]),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.updateListener.of(update => {
            if (update.docChanged) { updateStatus(); schedule(); }
            if (update.selectionSet || update.docChanged) setHasSelection(!update.state.selection.main.empty);
          }),
        ] }) });
        editor.current = view;
        if (!markdownFile) {
          const description = LanguageDescription.matchFilename(languages, file.name);
          void description?.load().then(support => { if (!abort.signal.aborted) view!.dispatch({ effects: language.current.reconfigure(support) }); }).catch(() => {});
        }
      } else {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text },
          annotations: Transaction.addToHistory.of(false),
          effects: writable.current.reconfigure([EditorState.readOnly.of(!complete), EditorView.editable.of(complete)]) });
      }
      if (complete && revision) source.current = { doc: view.state.doc, revision, bom, newline };
      setPartial(!complete); setLoading(false); updateStatus();
      if (file.line) {
        const line = view.state.doc.line(Math.min(file.line, view.state.doc.lines));
        view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
      }
    };
    const full = async () => {
      if (fetching || source.current || abort.signal.aborted) return fetching;
      fetching = (async () => {
        const url = new URL(outputFileUrl(file, 'content', hostId), location.origin);
        url.searchParams.set('edit', '1'); url.searchParams.set('workspaceRoot', root);
        const response = await fetch(url, { signal: abort.signal });
        if (response.status === 413) { setUneditable(true); setLoading(false); return; }
        if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? 'Could not open file for editing.');
        const revision = response.headers.get('X-Yard-File-Revision');
        if (!revision) throw new Error('The host did not confirm an editable file.');
        const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
        const bom = raw.startsWith('\uFEFF'), newline = /\r\n|[\r\n]/.exec(raw)?.[0] ?? '\n';
        const view = editor.current, position = view?.state.selection.main.head, scroll = view?.scrollDOM.scrollTop;
        install((bom ? raw.slice(1) : raw).replace(/\r\n?/g, '\n'), true, revision, bom, newline);
        if (view && position !== undefined) view.dispatch({ selection: { anchor: Math.min(position, view.state.doc.length) } });
        if (view && scroll !== undefined && !file.line) view.scrollDOM.scrollTop = scroll;
        if (focusAfterLoad.current) { focusAfterLoad.current = false; editor.current?.focus(); }
      })().catch(error => { if (!abort.signal.aborted) { setLoading(false); setError(failureText(error)); } }).finally(() => { fetching = undefined; });
      return fetching;
    };
    loadFull.current = full;
    const initial = async () => {
      if (!markdownFile || currentMode.current || file.line) return full();
      const response = await fetch(outputFileUrl(file, 'content', hostId), { headers: { Range: 'bytes=0-65535' }, signal: abort.signal });
      if (!response.ok) throw new Error('Could not open this file.');
      if (response.status !== 206) return full();
      let text = new TextDecoder().decode(await response.arrayBuffer(), { stream: true });
      if (text.includes('\n')) text = text.slice(0, text.lastIndexOf('\n') + 1);
      install(text.replace(/\r\n?/g, '\n'), false);
    };
    void initial().catch(error => { if (!abort.signal.aborted) { setLoading(false); setError(failureText(error)); } });
    const retain = (event: BeforeUnloadEvent) => { if (dirty() || saving.current) event.preventDefault(); };
    window.addEventListener('beforeunload', retain);
    updateStatus();
    return () => {
      alive.current = false; abort.abort(); clearTimeout(timer.current);
      window.removeEventListener('beforeunload', retain);
      editor.current?.destroy(); editor.current = null; source.current = undefined;
      previewCache.current = [];
      report.current('clean');
    };
  }, [file.path, hostId, root]);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ effects: mode.current.reconfigure(rich()) });
    if (!sourceMode) queueMicrotask(() => {
      if (!alive.current) return;
      previewCache.current = previewCache.current.filter(value => { if (!value.active) value.node.remove(); return value.active; });
      setPreviews([...previewCache.current]);
    });
  }, [sourceMode, rich, loading]);
  useEffect(() => { if (focusRequest && !loading) { loadFull.current(); editor.current?.focus(); } }, [focusRequest, loading, partial]);
  useEffect(() => {
    const view = editor.current;
    if (!file.line || !view || loading) return;
    if (partial) { void loadFull.current(); return; }
    const line = view.state.doc.line(Math.min(file.line, view.state.doc.lines));
    const end = file.endLine ? view.state.doc.line(Math.min(Math.max(file.line, file.endLine), view.state.doc.lines)).to : line.to;
    view.dispatch({ selection: { anchor: line.from, head: end }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
  }, [file.line, file.endLine, loading, partial]);
  const hrefAt = (target: EventTarget) => target instanceof Element ? target.closest<HTMLElement>('[data-md-href]') : null;
  const openLink = (href: string) => {
    const file = fileFromLink(href, links?.cwd ?? '');
    if (file && links) links.open(file);
    else if (/^https?:\/\//i.test(href)) {
      if (links?.openPage) links.openPage(href); else window.open(href, '_blank', 'noopener,noreferrer');
    }
  };
  const selectionAction = () => {
    const view = editor.current;
    if (!view || composer?.hostId !== hostId || !composer.insertReference || !composer.appendPrompt) return;
    const { from, to, empty } = view.state.selection.main;
    if (empty) return;
    const selection = { text: view.state.sliceDoc(from, to), startLine: view.state.doc.lineAt(from).number,
      endLine: view.state.doc.lineAt(to - 1).number };
    const lineRange = selection.startLine === selection.endLine ? String(selection.startLine) : selection.startLine + '–' + selection.endLine;
    const appendPrompt = composer.appendPrompt;
    return () => {
      const reference = referenceMarkup({ kind: 'file', label: file.name + ':' + lineRange, hostId,
        path: file.path + '#L' + selection.startLine + (selection.endLine === selection.startLine ? '' : '-L' + selection.endLine) });
      appendPrompt(reference + '\n\n' + quoteFileSelection(selection));
    };
  };
  const fileActions = () => ({ file, hostId, open: () => editor.current?.focus(), addSelection: selectionAction(),
    reveal: links?.reveal ? () => links.reveal!(file) : undefined });
  if (uneditable) return <><p className="yard-source-file-status" role="note">This file exceeds the 10 MiB editing limit.</p>{fallback}</>;
  return <section className="yard-file-editor" aria-label={markdownFile && !sourceMode ? 'Markdown file editor' : 'File source editor'}
    data-mode={markdownFile && !sourceMode ? 'markdown' : 'source'} data-partial={partial || undefined}
    onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) void save.current(); }}
    onMouseDownCapture={event => {
      if (event.button !== 0 || !partial || hrefAt(event.target) || event.target instanceof Element && event.target.closest('[data-file-selection-action]')) return;
      const view = editor.current, position = view?.posAtCoords({ x: event.clientX, y: event.clientY });
      if (view && position != null) view.dispatch({ selection: { anchor: position } });
      focusAfterLoad.current = true; void loadFull.current();
    }}
    onClick={event => { const link = hrefAt(event.target); if (link && !event.altKey) { event.preventDefault(); openLink(link.dataset.mdHref!); } }}
    onContextMenu={event => {
      const link = hrefAt(event.target), file = link && fileFromLink(link.dataset.mdHref!, links?.cwd ?? '');
      if (file && links && link) contextMenu(event, { file, hostId, open: () => links.open(file),
        reveal: links.reveal ? () => links.reveal!(file) : undefined }, link);
      else if (event.target instanceof Node && editor.current?.dom.contains(event.target)) contextMenu(event, fileActions());
    }} onKeyDown={event => {
      if ((event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') &&
          event.target instanceof Node && editor.current?.dom.contains(event.target)) contextMenu(event, fileActions());
    }} onScrollCapture={event => {
      if (!partial || !(event.target instanceof HTMLElement)) return;
      const { scrollTop, scrollHeight, clientHeight } = event.target;
      if (scrollTop > 0 && scrollHeight - scrollTop - clientHeight < 240) loadFull.current();
    }}>
    <div ref={mount} className="yard-file-editor-mount" />
    <div ref={previewParking} hidden inert />
    {hasSelection && composer?.hostId === hostId && composer.insertReference && composer.appendPrompt &&
      <button type="button" className="yard-file-copy yard-file-add-selection" aria-label="Add selection to chat" title="Add selection to chat"
        data-file-selection-action
        onMouseDown={event => event.preventDefault()} onClick={() => selectionAction()?.()}><MessageSquarePlus size={14} aria-hidden /></button>}
    {markdownFile && !sourceMode && <button type="button" className="yard-file-copy" aria-label="Copy Markdown" title="Copy Markdown"
      onClick={() => { void (async () => {
        await loadFull.current();
        if (editor.current && source.current) await writeClipboardText(editor.current.state.doc.toString());
      })().catch(error => setError(failureText(error))); }}><Copy size={14} aria-hidden /></button>}
    {previews.map(item => createPortal(item.metadata ? <MarkdownMetadata text={item.source} /> :
      <MarkdownFileBlocks tokens={item.tokens} partial={false} />, item.node))}
    <span className="sr-only" role="status">{loading ? 'Loading…' : status === 'saving' ? 'Saving…' : status === 'dirty' ? 'Unsaved changes' : 'Saved'}</span>
    {error && <div className="yard-file-edit-error" role="alert"><span>{error}</span>
      <button type="button" onClick={() => { if (source.current) void save.current(); else loadFull.current(); }}>Retry</button>
      {source.current && <button type="button" onClick={() => downloadWorkspaceBytes(encoded(editor.current!.state.doc), file.name)}>Save draft as…</button>}
    </div>}
  </section>;
}
