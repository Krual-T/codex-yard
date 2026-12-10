import { ArrowUp, Check, FolderClosed, Maximize2, Minimize2, Square, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { baseKeymap, exitCode, liftEmptyBlock, newlineInCode, splitBlock, toggleMark } from 'prosemirror-commands';
import { preference } from './preferences.ts';
import { closeHistory, history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { Fragment, Schema, Slice, type MarkSpec, type Node } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView, type DirectEditorProps } from 'prosemirror-view';
import type { TurnSummary } from '../../lib/codex-protocol.ts';
import type { StartupProject } from '../native/startup-sidebar.ts';
import { record } from '../native/protocol.ts';
import { browserAtoms, deleteQueuedSubmission, enqueueMessage, interruptTurn, reorderQueuedSubmissions, startQueuedSubmission, steerTurn,
  request as requestCommand, setConversationMode, stageComposerFile, WorkspaceRequestError, writeAtom, type QueuedSubmission, type SubmissionOptions } from './host.ts';
import { ComposerToolbar, FullAccessNotice, useComposerOptions, type ComposerToolbarHandle } from './composer-options.tsx';
import { AttachmentCard, AttachmentPicker, useComposerAttachments } from './composer-attachments.tsx';
import { composerInput, pastedTextThreshold, skillMentionMarkup, skillMentionSegments, type PromptAttachment, type PromptTextSpan } from './composer-input.ts';
import { pluginMentionMarkup, pluginMentionPath, pluginMentionSegments, validPluginId, type OutputType, type PluginMention } from './output-types.ts';
import { mergeLiveTurns, type TurnStream } from './turn-stream.ts';
import { AsyncQuestionPanel, useAsyncQuestionOpen } from './async-questions.tsx';
import { ComposerChanges, type OpenTurnChanges } from './turn-changes-view.tsx';
import { editForRequest, isBlockingRequest, TurnRequestCard, useTurnRequest } from './turn-requests.tsx';
import { QueuedMessages, queuedPrompt, useQueuedMessages } from './queued-messages.tsx';
import { ProjectMarker } from './project-marker.tsx';
import { pendingMessages, usePendingMessages, type PendingMessage } from './pending-messages.ts';
import { ConversationGoal, useConversationGoal } from './conversation-goal.tsx';
import { AccountUsageSummary, useConversationUsage } from './conversation-usage.tsx';
import { imageCommentPrompt, imageEditPrompt, type EditableImage, type ImageCommentGroup, type ImageEditAction } from './image-edit-model.ts';
import './image-edit-composer.css';
import { TurnPlanControls } from './turn-plan.tsx';
import { useComposerCommands, type ComposerCommand } from './composer-commands.tsx';
import { PageDialog } from './page-controls.tsx';
import { referenceMarkup, referenceSegments, type ComposerReference } from './composer-references.ts';
import { composerReferenceMime, readDroppedComposerReference } from './composer-context.tsx';
import { appendDictatedText, DictationButton } from './dictation.tsx';
import { createDictationBuffer } from './dictation-buffer.ts';

const ComposerMcp = lazy(() => import('./plugins.tsx').then(module => ({ default: module.McpSettings })));

const draftKey = 'composer-prompt-drafts-v1';
const draftFilesKey = 'yard-recovered-composer-files-v1';
const promptHistoryKey = 'prompt-history';
const globalHistory = 'global';
const inlineMarks = {
  strong: ['**', 'strong'], em: ['*', 'em'], strike: ['~~', 's'], code: ['`', 'code'],
} as const;
const richDraftKey = (scope: string) => 'rich:' + scope;
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } }, defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: 'h' + level, attrs: { level } })),
      toDOM: node => ['h' + (node.attrs.level >= 1 && node.attrs.level <= 6 ? node.attrs.level : 1), 0] },
    blockquote: { group: 'block', content: 'block+', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    code_block: { group: 'block', content: 'text*', marks: '', code: true, defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', { 'data-composer-code-block': '', dir: 'ltr' }, ['code', { spellcheck: 'false' }, 0]] },
    ordered_list: { group: 'block', content: 'list_item+', attrs: { order: { default: 1 } },
      parseDOM: [{ tag: 'ol', getAttrs: element => ({ order: Number(element.getAttribute('start')) || 1 }) }],
      toDOM: node => ['ol', { start: node.attrs.order, 'data-spread': 'false' }, 0] },
    bullet_list: { group: 'block', content: 'list_item+', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', { 'data-spread': 'false' }, 0] },
    list_item: { content: 'paragraph block*', defining: true, attrs: { checked: { default: null } },
      parseDOM: [{ tag: 'li[data-task-list-item]', getAttrs: element => ({ checked: element.dataset.checked === 'true' }),
        contentElement: '.task-list-item-content' }, { tag: 'li' }],
      toDOM: node => node.attrs.checked == null ? ['li', 0] : ['li', { 'data-task-list-item': 'true', 'data-checked': String(node.attrs.checked) },
        ['span', { class: 'task-list-item-checkbox', contenteditable: 'false' },
          ['input', { type: 'checkbox', 'aria-label': 'Toggle task', checked: node.attrs.checked ? '' : null, tabindex: '-1' }]],
        ['div', { class: 'task-list-item-content' }, 0]] },
    text: { group: 'inline' },
    skillMention: {
      inline: true, group: 'inline', atom: true, attrs: { name: {}, path: {} },
      leafText: node => skillMentionMarkup({ name: node.attrs.name, path: node.attrs.path }),
      toDOM: node => ['span', { class: '_Mention_a4hbb_2 yard-source-output-mention', 'data-skill-path': node.attrs.path,
        'data-skill-name': node.attrs.name, contenteditable: 'false', title: node.attrs.path }, '$' + node.attrs.name],
      parseDOM: [{ tag: 'span[data-skill-path]', getAttrs: (element: HTMLElement) => {
        const name = element.getAttribute('data-skill-name'), path = element.getAttribute('data-skill-path');
        return name && path && skillMentionSegments(skillMentionMarkup({ name, path })).some(segment => typeof segment !== 'string')
          ? { name, path } : false;
      } }],
    },
    pluginMention: {
      inline: true, group: 'inline', atom: true, attrs: { plugin: {}, label: {} },
      leafText: node => pluginMentionMarkup(mentionFromNode(node)),
      toDOM: node => {
        const mention = mentionFromNode(node);
        return ['span', { class: '_Mention_a4hbb_2 yard-source-output-mention', 'plugin-mention-path': pluginMentionPath(mention),
          'plugin-mention-name': mention.label, 'data-appearance': 'inline-mention', 'data-layout': 'inline-flow',
          'data-font-weight': 'medium', 'data-tone': 'accent', contenteditable: 'false' },
        ['span', { 'aria-hidden': 'true' }], mention.label];
      },
      parseDOM: [{ tag: 'span[plugin-mention-path]', getAttrs: (element: HTMLElement) => {
        const path = element.getAttribute('plugin-mention-path');
        const label = element.getAttribute('plugin-mention-name');
        const plugin = path?.startsWith('plugin://') ? path.slice(9) : '';
        return validPluginId(plugin) && label && !/[\]\r\n]/.test(label) ? { plugin, label } : false;
      } }],
    },
    referenceMention: {
      inline: true, group: 'inline', atom: true, marks: '',
      attrs: { kind: {}, label: {}, path: {}, hostId: { default: null } },
      leafText: node => referenceMarkup(referenceFromNode(node)),
      toDOM: node => {
        const reference = referenceFromNode(node);
        return ['span', { class: '_Mention_a4hbb_2 yard-source-output-mention',
          'data-composer-reference-kind': reference.kind, 'data-composer-reference-path': reference.path,
          'data-composer-reference-label': reference.label, 'data-composer-reference-host': reference.hostId ?? '',
          'data-appearance': 'inline-mention', 'data-layout': 'inline-flow',
          'data-font-weight': 'medium', 'data-tone': 'accent', title: reference.path, contenteditable: 'false' }, '@' + reference.label];
      },
      parseDOM: [{ tag: 'span[data-composer-reference-path]', getAttrs: (element: HTMLElement) => {
        const reference = { kind: element.dataset.composerReferenceKind, label: element.dataset.composerReferenceLabel,
          path: element.dataset.composerReferencePath, hostId: element.dataset.composerReferenceHost || undefined };
        try { referenceMarkup(reference as ComposerReference); return { ...reference, hostId: reference.hostId ?? null }; }
        catch { return false; }
      } }],
    },
    nativeAnnotation: {
      inline: true, group: 'inline', atom: true, marks: '',
      attrs: { text: {}, placeholder: { default: null }, id: {} },
      leafText: node => String(node.attrs.text),
      toDOM: node => ['span', { class: '_Mention_a4hbb_2 yard-source-output-mention',
        'data-native-annotation': '', title: 'This annotation is preserved while editing.', contenteditable: 'false' },
      node.attrs.placeholder ?? node.attrs.text],
    },
  },
  marks: Object.fromEntries(Object.entries(inlineMarks).map(([name, [delimiter, tag]]): [string, MarkSpec] => [name, {
    attrs: { delimiter: { default: delimiter } }, inclusive: false, ...(name === 'code' ? { code: true, excludes: '_' } : {}),
    parseDOM: [{ tag }], toDOM: () => [tag, name === 'code' ? { dir: 'ltr' } : {}, 0],
  }])),
});

function drafts() {
  const value = browserAtoms()[draftKey];
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}
function draftFiles(scope: string): PromptAttachment[] {
  const files = record(browserAtoms()[draftFilesKey])[scope];
  if (!Array.isArray(files)) return [];
  return files.flatMap(value => {
    const { name, path, image, audio, generatedImage, pastedText } = record(value);
    const generated = record(generatedImage);
    const pasted = record(pastedText);
    return typeof name === 'string' && typeof path === 'string' && path.startsWith('/') && typeof image === 'boolean'
      ? [{ name, path, image, ...(!image && audio === true ? { audio: true } : {}), ...(!image && pastedText && typeof pastedText === 'object' ? { pastedText: {
        ...(Number.isSafeInteger(pasted.characterCount) && Number(pasted.characterCount) >= 0 ? { characterCount: Number(pasted.characterCount) } : {}),
        ...(typeof pasted.preview === 'string' ? { preview: pasted.preview.slice(0, 500) } : {}),
      } } : {}), ...(image && typeof generated.id === 'string' && typeof generated.label === 'string'
        && Array.isArray(generated.comments) ? { generatedImage: { id: generated.id, label: generated.label,
          comments: generated.comments.flatMap(value => {
            const comment = record(value);
            return typeof comment.id === 'string' && typeof comment.text === 'string' &&
              typeof comment.x === 'number' && typeof comment.y === 'number' ? [{ id: comment.id, text: comment.text,
                x: Math.max(0, Math.min(1, comment.x)), y: Math.max(0, Math.min(1, comment.y)) }] : [];
          }) } } : {}) }] : [];
  });
}
async function saveDraftFiles(scope: string, files: readonly PromptAttachment[]) {
  const map = { ...record(browserAtoms()[draftFilesKey]) };
  if (!files.length && !(scope in map)) return;
  if (files.length) map[scope] = files;
  else delete map[scope];
  await writeAtom(draftFilesKey, map);
}
const unknownDeliveryKey = (scope: string) => 'unknown-delivery:' + scope;
function savedUnknownDelivery(scope: string): PendingMessage | undefined {
  const value = record(drafts()[unknownDeliveryKey(scope)]);
  return typeof value.id === 'string' && Array.isArray(value.input) && typeof value.startedAt === 'number' &&
    (value.deliveryUnknown === 'creation' || value.deliveryUnknown === 'delivery')
    ? { id: value.id, input: value.input, startedAt: value.startedAt, deliveryUnknown: value.deliveryUnknown,
      ...(typeof value.turnId === 'string' ? { turnId: value.turnId } : {}) } : undefined;
}
export async function persistUnknownDelivery(scope: string) {
  const message = pendingMessages.read(scope).find(message => message.deliveryUnknown);
  const map = drafts(), key = unknownDeliveryKey(scope);
  if (message) map[key] = message;
  else if (!(key in map)) return;
  else delete map[key];
  await writeAtom(draftKey, map);
}
/** Called after the submitted preparation is released, or after a closed
 * composer receives a definite rejection. Keep later input with its child. */
export async function moveComposerDraft(from: string, to: string) {
  if (from === to) return;
  const map = drafts(), files = draftFiles(from), before = draftFiles(to);
  const text = map[from];
  if (typeof text === 'string' && text) map[to] = [map[to], text].filter(part => typeof part === 'string' && part).join('\n\n');
  if (typeof text === 'string' && map[to] === text && map[richDraftKey(from)]) map[richDraftKey(to)] = map[richDraftKey(from)];
  delete map[richDraftKey(from)];
  delete map[from];
  await writeAtom(draftKey, map);
  if (files.length) {
    await saveDraftFiles(to, [...before, ...files.filter(file => !before.some(row => row.path === file.path))]);
    await saveDraftFiles(from, []);
  }
}
export async function recoverQueuedDraft(scope: string, item: QueuedSubmission) {
  const prompt = queuedPrompt(item);
  const saved = drafts();
  saved[scope] = [saved[scope], prompt.text].filter(part => typeof part === 'string' && part).join('\n\n');
  await writeAtom(draftKey, saved);
  const before = draftFiles(scope);
  await saveDraftFiles(scope, [...before, ...prompt.attachments.filter(file => !before.some(row => row.path === file.path))]);
}

function mentionFromNode(node: Node): PluginMention {
  return { label: node.attrs.label, plugin: node.attrs.plugin };
}

function pluginMention(mention: PluginMention) {
  return schema.node('pluginMention', { plugin: mention.plugin, label: mention.label });
}

function referenceFromNode(node: Node): ComposerReference {
  return { kind: node.attrs.kind, label: node.attrs.label, path: node.attrs.path,
    ...(node.attrs.hostId ? { hostId: node.attrs.hostId } : {}) };
}
type PromptEditorOptions = { hostId?: string; spans?: readonly PromptTextSpan[] };
function referenceNode(reference: ComposerReference, hostId?: string) {
  referenceMarkup(reference);
  return schema.node('referenceMention', { ...reference, hostId: reference.hostId ??
    (reference.kind === 'file' || reference.kind === 'directory' ? hostId : undefined) ?? null });
}
function content(text: string, options: PromptEditorOptions = {}) {
  const paragraphs: Node[] = [], inline: Node[] = [];
  function append(value: string) {
    const lines = value.split('\n');
    for (const [index, line] of lines.entries()) {
      if (index) { paragraphs.push(schema.node('paragraph', null, inline.splice(0))); }
      for (const segment of pluginMentionSegments(line)) {
        if (typeof segment !== 'string') { inline.push(pluginMention(segment)); continue; }
        for (const part of skillMentionSegments(segment)) {
          if (typeof part !== 'string') { inline.push(schema.node('skillMention', part)); continue; }
          for (const reference of referenceSegments(part)) inline.push(typeof reference === 'string'
            ? schema.text(reference) : referenceNode(reference, options.hostId));
        }
      }
    }
  }
  let offset = 0;
  for (const [id, span] of (options.spans ?? []).entries()) {
    if (span.from < offset || span.to <= span.from || text.slice(span.from, span.to) !== span.text) throw new Error('Invalid message annotation.');
    append(text.slice(offset, span.from));
    inline.push(schema.node('nativeAnnotation', { text: span.text, placeholder: span.placeholder, id }));
    offset = span.to;
  }
  append(text.slice(offset));
  paragraphs.push(schema.node('paragraph', null, inline));
  return schema.node('doc', null, paragraphs);
}

function formatDelimiter(name: string, value: unknown) {
  if (name === 'strong' && value === '__' || name === 'em' && value === '_') return value;
  if (Object.hasOwn(inlineMarks, name)) return inlineMarks[name as keyof typeof inlineMarks][0];
  return '';
}

function codeFence(value: string, minimum: number) {
  let length = minimum;
  for (const match of value.matchAll(/\x60+/g)) length = Math.max(length, match[0].length + 1);
  return '\x60'.repeat(length);
}

function promptInline(block: Node, native?: (node: Node) => string) {
  let text = '';
  block.forEach(node => {
    let value = node.type === schema.nodes.nativeAnnotation && native ? native(node) : node.text ?? node.type.spec.leafText?.(node) ?? '';
    for (const mark of [...node.marks].reverse()) {
      const code = mark.type.name === 'code';
      const fence = code ? codeFence(value, 1) : formatDelimiter(mark.type.name, mark.attrs.delimiter);
      const pad = code && /^(?:\x60| )|(?:\x60| )$/.test(value) ? ' ' : '';
      value = fence + pad + value + pad + fence;
    }
    text += value;
  });
  return text;
}

function promptBlock(block: Node, native?: (node: Node) => string): string {
  switch (block.type.name) {
    case 'paragraph': return promptInline(block, native);
    case 'heading': return '#'.repeat(Math.min(6, Math.max(1, Number(block.attrs.level) || 1))) + ' ' + promptInline(block, native);
    case 'code_block': {
      const code = block.textContent, fence = codeFence(code, 3);
      return fence + '\n' + code + '\n' + fence;
    }
    case 'blockquote': return promptText(block, native).split('\n').map(line => '> ' + line).join('\n');
    case 'ordered_list': case 'bullet_list': {
      const rows: string[] = [];
      block.forEach((item, _offset, index) => {
        const marker = block.type.name === 'ordered_list' ? (Number(block.attrs.order) + index) + '. ' : '- ';
        const task = item.attrs.checked == null ? '' : item.attrs.checked ? '[x] ' : '[ ] ';
        const [first, ...rest] = promptText(item, native).split('\n');
        rows.push(marker + task + first + rest.map(line => '\n' + ' '.repeat(marker.length) + line).join(''));
      });
      return rows.join('\n');
    }
    default: return block.textContent;
  }
}

function promptText(doc: Node, native?: (node: Node) => string) {
  let text = '';
  let previous: Node | undefined;
  doc.forEach(block => {
    const paragraph = schema.nodes.paragraph;
    if (previous) text += previous.type === paragraph && block.type === paragraph ? '\n' : '\n\n';
    text += promptBlock(block, native);
    previous = block;
  });
  return text;
}

function annotatedPrompt(doc: Node) {
  const tokens: { token: string; node: Node }[] = [], nonce = crypto.randomUUID();
  const serialized = promptText(doc, node => {
    const token = '\u0001' + nonce + ':' + tokens.length + '\u0002';
    tokens.push({ token, node }); return token;
  });
  const spans: PromptTextSpan[] = [];
  let text = '', offset = 0;
  for (const { token, node } of tokens) {
    const index = serialized.indexOf(token, offset);
    text += serialized.slice(offset, index);
    const from = text.length;
    text += node.attrs.text;
    spans.push({ from, to: text.length, text: node.attrs.text, placeholder: node.attrs.placeholder });
    offset = index + token.length;
  }
  return { text: text + serialized.slice(offset), spans };
}

function newline(view: EditorView) {
  const { state, dispatch } = view;
  const { $from } = state.selection;
  const item = schema.nodes.list_item!;
  if ($from.depth > 1 && $from.node(-1).type === item) {
    if ($from.parent.content.size === 0 && liftListItem(item)(state, dispatch)) return true;
    if (splitListItem(item, { checked: $from.node(-1).attrs.checked })(state, dispatch)) return true;
  }
  return newlineInCode(state, dispatch) || liftEmptyBlock(state, dispatch) || splitBlock(state, dispatch);
}

function replaceMarkdownPrefix(view: EditorView, from: number, char: string) {
  const { state } = view, position = state.doc.resolve(from);
  const { parent } = position;
  if (parent.type !== schema.nodes.paragraph || position.parentOffset !== parent.content.size || parent.content.size > 10) return false;
  const prefix = parent.textContent + char;
  const item = schema.nodes.list_item!;
  const task = /^\[([ xX])\] $/.exec(prefix);
  if (task && position.depth >= 3 && position.node(-1).type === item && position.node(-2).type === schema.nodes.bullet_list) {
    view.dispatch(state.tr.setNodeMarkup(position.before(-1), undefined, { checked: task[1]!.toLowerCase() === 'x' })
      .delete(position.start(), from));
    return true;
  }
  const marker = /^(#{1,6}|>|[-+*]|\d{1,9}\.) $/.exec(prefix)?.[1];
  let node: Node;
  if (prefix === '\x60\x60\x60') node = schema.node('code_block');
  else if (!marker || position.depth !== 1) return false;
  else if (marker.startsWith('#')) node = schema.node('heading', { level: marker.length });
  else if (marker === '>') node = schema.node('blockquote', null, schema.node('paragraph'));
  else node = schema.node(marker.endsWith('.') ? 'ordered_list' : 'bullet_list',
    marker.endsWith('.') ? { order: Number(marker.slice(0, -1)) } : null, item.create(null, schema.node('paragraph')));
  const start = position.before();
  const tr = state.tr.replaceWith(start, position.after(), node);
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1))).scrollIntoView());
  return true;
}

function checkedPromptDocument(text: string, json: unknown, options: PromptEditorOptions = {}) {
  if (json != null) {
    try {
      const saved = schema.nodeFromJSON(json);
      saved.check();
      if (saved.type === schema.topNodeType && promptText(saved) === text) return saved;
    } catch { /* Older editors may use a different schema. */ }
  }
  return content(text, options);
}

function promptHistory(): Record<string, unknown> {
  const saved = browserAtoms()[promptHistoryKey];
  return Array.isArray(saved) ? { [globalHistory]: saved } : { ...record(saved) };
}

function promptEntries(history: Record<string, unknown>, scope: string): unknown[] {
  const value = history[scope];
  return Array.isArray(value) ? value : [];
}

function historyText(entry: unknown) {
  const { markdown, plain } = record(entry);
  return typeof entry === 'string' ? entry : typeof markdown === 'string' ? markdown : typeof plain === 'string' ? plain : '';
}

function rememberPrompt(scope: string, doc: Node) {
  const plain = promptText(doc);
  if (!plain.trim()) return;
  const history = promptHistory();
  const entries = promptEntries(history, scope);
  // Match the pinned editor's 20 prompts per scope and 100 thread scopes.
  delete history[scope];
  history[scope] = [...entries, { plain, document: doc.toJSON() }].slice(-20);
  for (const key of Object.keys(history).filter(key => key !== globalHistory && key !== 'chatgpt-global').slice(0, -100)) delete history[key];
  void writeAtom(promptHistoryKey, history).catch(console.error);
}

function placeholder(label: string) {
  return new Plugin({
    props: {
      decorations({ doc }) {
        if (doc.childCount !== 1 || doc.firstChild?.type !== schema.nodes.paragraph || doc.firstChild.content.size) return DecorationSet.empty;
        return DecorationSet.create(doc, [Decoration.node(0, doc.content.size, {
          class: 'placeholder', 'data-empty-paragraph': 'true', 'data-placeholder': label,
        })]);
      },
    },
  });
}

export function mountPromptEditor(mount: HTMLElement, text: string, label: string, onChange: (text: string, spans?: readonly PromptTextSpan[]) => void,
  attributes: NonNullable<DirectEditorProps['attributes']> = {}, historyScope?: string, onEnter?: (event: KeyboardEvent) => boolean,
  suggestions?: { keyDown(view: EditorView, event: KeyboardEvent): boolean; update(view: EditorView): void }, savedDocument?: unknown,
  options: PromptEditorOptions = {}) {
  let selection: { index: number; text: string } | undefined;
  const editor = new EditorView(mount, {
    state: EditorState.create({ doc: checkedPromptDocument(text, savedDocument, options), schema,
      plugins: [placeholder(label), ...(options.spans?.length ? [new Plugin({
        filterTransaction(transaction) {
          if (!transaction.docChanged) return true;
          const spans: Node[] = [];
          transaction.doc.descendants(node => { if (node.type === schema.nodes.nativeAnnotation) spans.push(node); });
          return spans.length === options.spans!.length && spans.every((node, index) => node.attrs.id === index &&
            node.attrs.text === options.spans![index]!.text && node.attrs.placeholder === options.spans![index]!.placeholder);
        },
      })] : []), history(), keymap({
        'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo,
        'Mod-b': toggleMark(schema.marks.strong!), 'Mod-i': toggleMark(schema.marks.em!), 'Mod-e': toggleMark(schema.marks.code!),
        Tab: sinkListItem(schema.nodes.list_item!), 'Shift-Tab': liftListItem(schema.nodes.list_item!),
      }), keymap(baseKeymap)] }),
    attributes: { enterkeyhint: 'send', spellcheck: 'false', ...attributes, 'aria-label': label, 'aria-multiline': 'true',
      'aria-placeholder': label, role: 'textbox', tabindex: '0', dir: 'auto' },
    handleDOMEvents: {
      keydown(view, event) {
        if (suggestions?.keyDown(view, event)) { event.preventDefault(); event.stopPropagation(); return true; }
        if (event.key !== 'Enter' || !(event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) ||
            event.isComposing || event.keyCode === 229 || view.composing) return false;
        // Android's synthesized Enter omits modifiers. Handle explicit physical
        // keyboard shortcuts before that conversion, while leaving IME Enter to
        // ProseMirror's composition-aware DOM processing.
        if (!event.shiftKey && !event.altKey && onEnter?.(event)) {
          event.preventDefault(); event.stopPropagation(); return true;
        }
        if (event.shiftKey || event.altKey) {
          event.preventDefault();
          return event.altKey && (event.ctrlKey || event.metaKey) && exitCode(view.state, view.dispatch) || newline(view);
        }
        return false;
      },
    },
    handleTextInput(view, from, to, text) {
      if (view.composing || text.length !== 1 || from !== to) return false;
      if ((text === ' ' || text === '\x60') && replaceMarkdownPrefix(view, from, text)) return true;
      if (!'*_~\x60 '.includes(text)) return false;
      const { state } = view, start = state.doc.resolve(from);
      const before = start.nodeBefore;
      if (!before?.isText || before.marks.length || start.parent.type.spec.code) return false;
      const afterSpace = text === ' ';
      const value = before.text!.slice(-2048) + (afterSpace ? '' : text);
      const match = /(?:^|[^\\\w\x60])(\x60)([^ \x60](?:[^\x60]*?[^ \x60])?)\x60$/.exec(value) ??
        /(?:^|[^\\\w*_])(\*\*|__)([^\s*_](?:[^*_]*?[^\s*_])?)\1$/.exec(value) ??
        (afterSpace ? /(?:^|[^\\\w*_~])(\*|_|~~)([^\s*_~](?:[^*_~]*?[^\s*_~])?)\1$/.exec(value) : null);
      if (!match) return false;
      const [, delimiter = '', body = ''] = match;
      const name = delimiter === '\x60' ? 'code' : delimiter === '~~' ? 'strike' : delimiter.length === 1 ? 'em' : 'strong';
      const pos = from - body.length - delimiter.length * 2 + (afterSpace ? 0 : text.length);
      const node = schema.text(body, [schema.marks[name]!.create({ delimiter })]);
      view.dispatch(state.tr.replaceWith(pos, to, afterSpace ? [node, schema.text(' ')] : node).setStoredMarks([]).scrollIntoView());
      return true;
    },
    handlePaste(view, event) {
      if (view.state.selection.$from.parent.type.spec.code) return false;
      const text = event.clipboardData?.getData('text/plain');
      if (!text || !referenceSegments(text).some(segment => typeof segment !== 'string')) return false;
      view.dispatch(closeHistory(view.state.tr).replaceSelection(content(text, { hostId: options.hostId }).slice(0)).scrollIntoView());
      return true;
    },
    handleClickOn(view, _position, node, start, event) {
      if (node.type !== schema.nodes.list_item || node.attrs.checked == null || !(event.target instanceof HTMLInputElement)) return false;
      view.dispatch(view.state.tr.setNodeMarkup(start, undefined, { checked: !node.attrs.checked }));
      return true;
    },
    handleKeyDown(view, event) {
      const { key } = event;
      if (suggestions?.keyDown(view, event)) { event.stopPropagation(); return true; }
      // ProseMirror routes Android/iOS DOM-based Enter through this handler too.
      // React's DOM keydown listener never sees those synthesized editor events.
      if (key === 'Enter' && !event.shiftKey && !event.altKey && !event.isComposing && event.keyCode !== 229 &&
          !view.composing && onEnter?.(event)) {
        event.stopPropagation();
        return true;
      }
      if (!historyScope || key !== 'ArrowUp' && key !== 'ArrowDown' || event.altKey || event.ctrlKey ||
          event.shiftKey || event.metaKey || event.isComposing || event.keyCode === 229 || view.composing) return false;
      const { state } = view;
      if (!state.selection.empty || !state.selection.eq(Selection.atEnd(state.doc))) return false;
      const entries = promptEntries(promptHistory(), historyScope);
      if (!entries.length || !selection && (key === 'ArrowDown' || !!promptText(state.doc).trim())) return false;
      const index = selection ? (selection.index + (key === 'ArrowUp' ? -1 : 1) + entries.length) % entries.length
        : entries.length - 1;
      const end = key === 'ArrowDown' && selection?.index === entries.length - 1;
      const entry = end ? undefined : entries[index];
      const text = historyText(entry);
      const restored = checkedPromptDocument(text, record(entry).document);
      selection = end ? undefined : { index, text };
      const transaction = state.tr.replaceWith(0, state.doc.content.size, restored.content);
      view.dispatch(transaction.setSelection(Selection.atEnd(transaction.doc)));
      view.focus();
      event.stopPropagation();
      return true;
    },
    dispatchTransaction(transaction) {
      const next = editor.state.apply(transaction);
      editor.updateState(next);
      suggestions?.update(editor);
      if (transaction.docChanged) {
        const { text, spans } = options.spans?.length ? annotatedPrompt(next.doc) : { text: promptText(next.doc), spans: undefined };
        if (selection?.text !== text) selection = undefined;
        onChange(text, spans);
      }
    },
  });
  return editor;
}

type ProjectOption = StartupProject & { hostId: string; hostLabel?: string };
type ProjectPicker = { menuId: string; options: ProjectOption[]; selected?: ProjectOption; select(id?: string, hostId?: string): void };

function ProjectRail({ menuId, options, selected, select }: ProjectPicker) {
  const menu = useRef<HTMLDivElement>(null);
  const projectLabel = (option: ProjectOption) => option.hostLabel ? option.label + ' (' + option.hostLabel + ')' : option.label;
  const label = selected ? projectLabel(selected) : 'Choose project';
  return <div className="yard-source-project-rail">
    <div data-composer-utility-rail="" className="yard-source-project-rail-surface">
      <button type="button" aria-label={selected ? 'Change project: ' + label : label} className="yard-source-project-trigger hover:bg-primary-ghost-hover"
        popoverTarget={menuId} data-composer-navigation-target="workspace-project" data-selected={selected ? '' : undefined}>
        {selected?.appearance ? <ProjectMarker appearance={selected.appearance} /> : <FolderClosed size={16} aria-hidden="true" />}<span>{label}</span>
      </button>
      {selected && <button type="button" className="yard-source-project-clear"
        onClick={() => select()} title="Don't work in a project" aria-label="Don't work in a project">
        <X size={12} aria-hidden="true" />
      </button>}
    </div>
    <div id={menuId} ref={menu} popover="auto" aria-label="Workspace projects" className="yard-source-project-menu">
      <button type="button" onClick={() => { select(); menu.current?.hidePopover(); }}>
        {!selected && <Check size={14} aria-hidden="true" />}<span>No project</span>
      </button>
      {options.map(option => <button type="button" key={JSON.stringify([option.hostId, option.id])}
        onClick={() => { select(option.id, option.hostId); menu.current?.hidePopover(); }}>
        {selected?.hostId === option.hostId && selected.id === option.id ? <Check size={14} aria-hidden="true" /> : option.appearance
          ? <ProjectMarker appearance={option.appearance} size={14} /> : <FolderClosed size={14} aria-hidden />}
        <span>{projectLabel(option)}</span>
      </button>)}
    </div>
  </div>;
}

const noStream = () => () => {};

export type RunMessageEdit = (run: (stillSelected: () => boolean) => Promise<void>) => Promise<void>;
export type ImageComposerPlacement = { left: number; bottom: number; width: number };
export type ComposerImageAttachments = { images: readonly string[]; comments: readonly ImageCommentGroup[]; pendingEditId?: string };
const emptyImageAttachments: ComposerImageAttachments = { images: [], comments: [] };
export type ComposerHandle = { appendOutput(type: OutputType): void; insertPlugin(mention: PluginMention): void;
  insertReference(reference: ComposerReference): void;
  appendPrompt(text: string, kind?: 'followup'): void;
  openAttachmentPicker(): void; focus(): void; stop(turnId: string): Promise<void>;
  imageEdit(action: ImageEditAction): Promise<void>;
  element(): HTMLFormElement | null;
  placeImageEditor(placement?: ImageComposerPlacement): void;
  imageAttachments(): ComposerImageAttachments;
  subscribeImageAttachments(listener: () => void): () => void;
  runMessageEdit: RunMessageEdit };

export function Composer({ ref, scope, label, projectId, projects, stream, draftSource, draftHostId = 'local', historyTurns, onSend, openQueuedSidechat, openGoal, openChanges, destinationKnown = true }: {
  ref?: Ref<ComposerHandle>;
  scope: string; label: string;
  projectId?: string;
  destinationKnown?: boolean;
  projects?: ProjectPicker;
  stream?: TurnStream;
  draftSource?: TurnStream;
  draftHostId?: string;
  historyTurns?: TurnSummary[];
  onSend?: (text: string, permissionChoice: string | undefined, attachments: readonly PromptAttachment[], clientUserMessageId: string,
    options?: SubmissionOptions) => Promise<void | (() => void | Promise<void>)>;
  openQueuedSidechat?(item: QueuedSubmission): Promise<void>;
  openChanges?: OpenTurnChanges;
  openGoal?(threadId: string, hostId: string): void;
}) {
  const hostId = stream?.hostId ?? draftSource?.hostId ?? draftHostId;
  const home = !!projects;
  const questionOpen = useAsyncQuestionOpen();
  const historyScope = home && hostId === 'local' ? globalHistory : scope;
  const options = useComposerOptions(stream, projectId, hostId, destinationKnown, draftSource);
  const goal = useConversationGoal(stream?.threadId, hostId);
  const usage = useConversationUsage(stream?.threadId, hostId);
  const attachments = useComposerAttachments(JSON.stringify([scope, projectId]), hostId);
  const [imagePlacement, setImagePlacement] = useState<ImageComposerPlacement>();
  const [pendingImageEdit, setPendingImageEdit] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const wrapper = form.current?.parentElement;
    if (!wrapper || !imagePlacement) return;
    // Keep the original editor mounted, including selection and undo history.
    // The wrapper is the named query container; positioning the form inside it
    // would make that container the form's fixed-position containing block.
    const placement = { position: 'absolute', left: imagePlacement.left + 'px', right: 'auto',
      bottom: imagePlacement.bottom + 'px', width: imagePlacement.width + 'px',
      'z-index': '60', visibility: 'visible', margin: '0' };
    const previous = Object.keys(placement).map(key => [key, wrapper.style.getPropertyValue(key), wrapper.style.getPropertyPriority(key)]);
    for (const [key, value] of Object.entries(placement)) wrapper.style.setProperty(key, value);
    return () => { for (const [key, value, priority] of previous) {
      if (value) wrapper.style.setProperty(key!, value, priority); else wrapper.style.removeProperty(key!);
    } };
  }, [imagePlacement]);
  const compact = (questionOpen || !!imagePlacement) && !attachments.items.length;
  const imageListeners = useRef(new Set<() => void>());
  const imageSnapshot = useMemo<ComposerImageAttachments>(() => ({
    ...(pendingImageEdit ? { pendingEditId: pendingImageEdit } : {}),
    images: attachments.items.flatMap(row => row.file?.generatedImage ? [row.file.generatedImage.id] : []),
    comments: attachments.items.flatMap(row => {
      const file = row.file, image = file?.generatedImage;
      return file && image ? [{ image: { id: image.id, label: image.label, image: { path: file.path, name: file.name } }, comments: image.comments }] : [];
    }),
  }), [attachments.items, pendingImageEdit]);
  const imageSnapshotRef = useRef(emptyImageAttachments);
  const stagedImages = useRef(new Map<string, Promise<PromptAttachment>>());
  useLayoutEffect(() => {
    imageSnapshotRef.current = imageSnapshot;
    for (const listener of imageListeners.current) listener();
  }, [imageSnapshot]);
  const layout = compact ? 'single-line' : 'multiline';
  const mount = useRef<HTMLDivElement>(null);
  const editorId = useId();
  const [expanded, setExpanded] = useState(false);
  const [expandable, setExpandable] = useState(false);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const toolbar = useRef<ComposerToolbarHandle>(null);
  const [commandDialog, setCommandDialog] = useState<'status' | 'mcp'>();
  const view = useRef<EditorView | null>(null);
  const dictationBuffer = useRef<ReturnType<typeof createDictationBuffer> | null>(null);
  const recoveredFiles = useRef<PromptAttachment[]>([]);
  const preparing = useRef<{ id: string; doc: Node; text: string; files: readonly PromptAttachment[] } | undefined>(undefined);
  const preparations = usePendingMessages(scope);
  const busy = useRef(false);
  const queueBusy = useRef(false);
  const stopRequested = useRef<string | undefined>(undefined);
  const [stopping, setStopping] = useState<string>();
  const request = useTurnRequest(stream?.threadId, hostId);
  const blocked = request && isBlockingRequest(request);
  const subscribe = stream?.subscribe ?? noStream;
  const requestedEdit = useSyncExternalStore(subscribe, () => request?.kind === 'file' && stream
    ? editForRequest(request, mergeLiveTurns(historyTurns, stream.read())) : undefined);
  const latestStatus = useSyncExternalStore(subscribe, () => stream && mergeLiveTurns(historyTurns, stream.read()).at(-1)?.status);
  const activeTurn = useSyncExternalStore(subscribe, () => {
    const latest = stream && mergeLiveTurns(historyTurns, stream.read()).at(-1);
    return latest?.status === 'inProgress' ? latest.id : null;
  });
  const queue = useQueuedMessages(stream?.threadId, hostId);
  const [queuePending, setQueuePending] = useState(false);
  const [editingQueued, setEditingQueued] = useState(false);
  const [populated, setPopulated] = useState(() => typeof drafts()[scope] === 'string' && !!String(drafts()[scope]).trim());
  const [operationStatus, setStatus] = useState<'idle' | 'sending' | 'uncertain'>('idle');
  const unknownDelivery = preparations.find(message => message.deliveryUnknown);
  const status = unknownDelivery ? 'uncertain' : draftSource && preparations.length ? 'sending' : operationStatus;
  const [failure, setFailure] = useState<string>();
  const commandDisabled = status !== 'idle' || !!blocked || options.pending || !destinationKnown;
  const settingsDisabled = !options.settings || !!draftSource && !stream;
  const commandItems: ComposerCommand[] = [
    { id: 'files', title: 'Files and folders', description: 'Attach files from this device', group: 'Add',
      run: () => attachmentPicker.current?.click() },
    { id: 'folder', title: 'Upload folder', description: 'Attach the files in a folder from this device', group: 'Add',
      run: () => folderPicker.current?.click() },
    { id: 'model', title: 'Model', description: 'Choose a model and reasoning effort', disabled: settingsDisabled,
      run: () => toolbar.current?.model() },
    { id: 'permissions', title: 'Permissions', description: 'Change approval and access settings', disabled: settingsDisabled,
      run: () => toolbar.current?.permissions() },
    { id: 'plan', title: options.mode === 'plan' ? 'Turn off plan mode' : 'Plan mode', description: 'Plan before making changes',
      disabled: !!activeTurn || settingsDisabled, run: () => options.chooseMode(options.mode === 'plan' ? 'default' : 'plan') },
    { id: 'chat', title: 'Chat mode', description: 'Return to the default conversation mode',
      disabled: !!activeTurn || settingsDisabled, run: () => options.chooseMode('default') },
    { id: 'status', title: 'Status', description: 'Show chat ID, context usage and rate limits',
      run: () => { setCommandDialog('status'); void usage.refresh(); } },
    { id: 'mcp', title: 'MCP', description: 'Show connected MCP servers', run: () => setCommandDialog('mcp') },
    { id: 'init', title: 'Init', description: 'Create an AGENTS.md guide for this project', requiresEmpty: true,
      insert: 'Create an AGENTS.md file for this repository. Inspect its structure, development commands and conventions, and write a concise contributor guide.' },
    ...(stream ? [{ id: 'compact', title: 'Compact', description: 'Summarize this chat to free context', requiresEmpty: true,
      disabled: !!activeTurn, run: () => requestCommand('thread/compact/start', { threadId: stream.threadId }, { hostId }) }] : []),
    ...(stream && openGoal ? [{ id: 'goal', title: 'Goal', description: 'Set or edit this conversation’s goal',
      run: () => openGoal(stream.threadId, hostId) }] : []),
  ];
  const commandMenu = useComposerCommands({ editor: view, anchor: form, scope, hostId, threadId: stream?.threadId, cwd: options.settings?.cwd,
    disabled: commandDisabled, commands: commandItems, parse: text => content(text, { hostId }).firstChild!.content, fail: setFailure });
  const suggestions = useRef(commandMenu);
  useLayoutEffect(() => { suggestions.current = commandMenu; });
  useLayoutEffect(() => {
    const saved = savedUnknownDelivery(scope);
    if (saved && !pendingMessages.read(scope).some(message => message.id === saved.id)) pendingMessages.add(scope, saved);
    return pendingMessages.subscribe(scope, () => { void persistUnknownDelivery(scope).catch(console.error); });
  }, [scope]);
  function persistDraft(text: string) {
    const current = drafts();
    // Keep the submitted draft recoverable until delivery is known, while
    // allowing the user to type their next message in the cleared editor.
    const saved = [preparing.current?.text, text].filter(Boolean).join('\n\n');
    if (saved) current[scope] = saved; else delete current[scope];
    const doc = view.current?.state.doc;
    let rich = false;
    doc?.descendants(node => { if (node.marks.length || node.isAtom && !node.isText || node.isBlock && node.type !== schema.nodes.paragraph) rich = true; });
    if (saved === text && rich) current[richDraftKey(scope)] = doc!.toJSON();
    else delete current[richDraftKey(scope)];
    void writeAtom(draftKey, current).catch(console.error);
  }
  function releasePreparation(id: string) {
    const held = preparing.current;
    if (held?.id !== id) return;
    preparing.current = undefined;
    setPendingImageEdit(current => current === id ? undefined : current);
    if (view.current) persistDraft(promptText(view.current.state.doc));
    else {
      const saved = String(drafts()[scope] ?? '');
      persistDraft(saved === held.text ? '' : saved.startsWith(held.text + '\n\n') ? saved.slice(held.text.length + 2) : saved);
    }
    removeAttachments([], held.files.map(file => file.path));
  }
  useEffect(() => {
    const held = preparing.current;
    if (status === 'uncertain' && held && !preparations.some(message => message.id === held.id)) {
      releasePreparation(held.id);
      busy.current = false; setStatus('idle'); setFailure(undefined);
    }
  }, [preparations, status]);
  const stop = useCallback(async (turnId: string) => {
    if (!stream || activeTurn !== turnId || stopRequested.current === turnId) return;
    stopRequested.current = turnId;
    setStopping(turnId);
    setFailure(undefined);
    try { await interruptTurn(stream.threadId, turnId, stream.hostId); }
    catch (error) {
      if (stopRequested.current !== turnId) return;
      stopRequested.current = undefined;
      setStopping(undefined);
      throw error;
    }
  }, [activeTurn, stream]);
  function insertReference(reference: ComposerReference) {
    const editor = view.current;
    if (status !== 'idle' || blocked || !destinationKnown || !editor || editor.composing) return;
    if ((reference.kind === 'file' || reference.kind === 'directory') && reference.hostId && reference.hostId !== hostId) {
      setFailure('This file belongs to another host. Open its conversation to reference it.'); return;
    }
    try {
      const { state } = editor;
      const before = state.selection.$from.nodeBefore;
      const prefix = before && (!before.isText || !/\s$/.test(before.textContent)) ? [schema.text(' ')] : [];
      const fragment = Fragment.fromArray([...prefix, referenceNode(reference, hostId), schema.text(' ')]);
      const from = state.selection.from;
      const transaction = closeHistory(state.tr).replaceWith(from, state.selection.to, fragment);
      editor.dispatch(transaction.setSelection(Selection.near(transaction.doc.resolve(from + fragment.size))).scrollIntoView());
      editor.focus();
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
  }
  useImperativeHandle(ref, () => ({
    focus() { view.current?.focus(); },
    appendPrompt(text, kind) {
      const editor = view.current;
      if (kind === 'followup' && (!editor || editor.composing || !editor.editable || !editor.dom.getClientRects().length ||
          editor.dom.closest('[inert]') || form.current?.querySelector('[data-dictating]'))) {
        setFailure('Couldn’t add the suggested follow-up to your draft');
        return;
      }
      if (!editor || editor.composing) return;
      const { state } = editor;
      if (kind === 'followup') {
        const end = Selection.atEnd(state.doc), before = end.$from.nodeBefore;
        const prompt = content(text, { hostId });
        const transaction = closeHistory(state.tr);
        if (state.doc.lastChild?.type === schema.nodes.code_block || state.doc.lastChild?.isAtom) {
          transaction.insert(state.doc.content.size, prompt.content).setSelection(Selection.atEnd(transaction.doc));
        } else {
          transaction.setSelection(end);
          if (before && (!before.isText || !/\s$/.test(before.textContent))) transaction.insertText(' ');
          transaction.replaceSelection(Slice.maxOpen(prompt.content));
        }
        editor.dispatch(transaction.scrollIntoView());
        editor.focus();
        return;
      }
      const prefix = state.doc.textContent && !/\s$/.test(state.doc.textContent) ? '\n\n' : '';
      const transaction = closeHistory(state.tr).setSelection(Selection.atEnd(state.doc))
        .replaceSelection(content(prefix + text, { hostId }).slice(0));
      editor.dispatch(transaction.scrollIntoView()); editor.focus();
    },
    imageEdit,
    element: () => form.current,
    placeImageEditor(placement) { setImagePlacement(before => before?.left === placement?.left &&
      before?.bottom === placement?.bottom && before?.width === placement?.width ? before : placement); },
    imageAttachments: () => imageSnapshotRef.current,
    subscribeImageAttachments(listener) { imageListeners.current.add(listener); return () => { imageListeners.current.delete(listener); }; },
    openAttachmentPicker() { if (status === 'idle') attachmentPicker.current?.click(); },
    insertReference,
    insertPlugin(mention) {
      const editor = view.current;
      if (status !== 'idle' || !editor || editor.composing) return;
      const { state } = editor;
      const before = state.selection.$from.nodeBefore;
      const prefix = before && (!before.isText || !/\s$/.test(before.textContent)) ? [schema.text(' ')] : [];
      const fragment = Fragment.fromArray([...prefix, pluginMention(mention), schema.text(' ')]);
      const from = state.selection.from;
      const transaction = closeHistory(state.tr).replaceWith(from, state.selection.to, fragment);
      editor.dispatch(transaction.setSelection(Selection.near(transaction.doc.resolve(from + fragment.size))));
      editor.focus();
    },
    stop,
    async runMessageEdit(run) {
      const editor = view.current;
      if (!editor || status !== 'idle' || busy.current || queueBusy.current || options.pending || blocked) {
        throw new Error('Wait for the current message operation to finish.');
      }
      busy.current = true;
      setStatus('sending');
      try { await run(() => view.current === editor); }
      finally { busy.current = false; setStatus('idle'); }
    },
    appendOutput(type) {
      const editor = view.current;
      if (!editor || editor.composing) return;
      const { state } = editor;
      const transaction = closeHistory(state.tr).setSelection(Selection.atEnd(state.doc));
      const prefix = state.doc.lastChild?.content.size && !/\s$/.test(state.doc.lastChild.textContent) ? ' ' : '';
      const prompt = Fragment.fromArray([schema.text(prefix + 'Create a new ' + type.kind + ' with '), pluginMention(type),
        schema.text('. Start by asking me what it should be about.')]);
      editor.dispatch(transaction.replaceWith(transaction.selection.from, transaction.selection.to, prompt));
      editor.dispatch(closeHistory(editor.state.tr));
    },
  }), [stop, status, options.pending, options.draftPermission?.id, blocked, attachments.items, attachments.pending,
    onSend, queue.mode, activeTurn, historyTurns]);
  const enterKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  useLayoutEffect(() => {
    enterKey.current = event => {
      const mode = expanded ? 'cmdAlways' : preference<string>('composerEnterBehavior', 'enter');
      const commandToSend = mode === 'cmdAlways' || mode === 'cmdIfMultiline' && !!view.current?.state.doc.textBetween(0, view.current.state.doc.content.size, '\n').includes('\n');
      if (commandToSend && !event.metaKey && !event.ctrlKey) return false;
      const reverseFollowUp = (event.metaKey || event.ctrlKey) && !commandToSend;
      if (reverseFollowUp && !activeTurn) return false;
      if (!event.repeat) void submit(reverseFollowUp);
      return true;
    };
  });
  useLayoutEffect(() => {
    const saved = drafts()[scope];
    const editor = mountPromptEditor(mount.current!, typeof saved === 'string' ? saved : '', label, text => {
      setPopulated(!!text.trim());
      if (!text.trim()) setExpanded(false);
      persistDraft(text);
    }, { 'data-codex-composer': 'true', 'data-composer-markdown': '' }, historyScope, event => enterKey.current(event), {
      keyDown: (view, event) => suggestions.current.keyDown(view, event), update: view => suggestions.current.update(view),
    }, drafts()[richDraftKey(scope)], { hostId });
    view.current = editor;
    const buffer = createDictationBuffer(editor, text => {
      if (view.current !== editor || editor.isDestroyed) return;
      try {
        const { state } = editor, end = state.selection.to;
        const before = state.doc.resolve(end).nodeBefore?.textContent ?? '';
        const inserted = appendDictatedText(before, text).slice(before.length);
        editor.dispatch(closeHistory(state.tr).insertText(inserted, end, end).scrollIntoView());
        editor.focus();
      } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    });
    dictationBuffer.current = buffer;
    stagedImages.current.clear();
    return () => { buffer.dispose(); dictationBuffer.current = null; view.current = null; editor.destroy(); };
  }, [scope, label, historyScope, hostId]);

  useLayoutEffect(() => {
    const input = mount.current, editor = view.current?.dom, root = form.current;
    if (!input || !editor || !root || compact) return;
    function measure() {
      if (!input!.clientHeight) return;
      if (expanded) {
        // Leave room for the title bar, footer, notices and attachments.
        const chrome = root!.getBoundingClientRect().height - input!.getBoundingClientRect().height;
        input!.style.setProperty('--yard-composer-expanded-limit', Math.max(44, innerHeight - 64 - chrome) + 'px');
      }
      const doc = view.current?.state.doc;
      const lineHeight = Number.parseFloat(getComputedStyle(editor!).lineHeight);
      setExpandable(!!doc && (doc.childCount > 1 || doc.textBetween(0, doc.content.size, '\n').includes('\n'))
        || editor!.offsetHeight >= lineHeight * 5 || input!.scrollHeight > input!.clientHeight + 1);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(input); observer.observe(editor); observer.observe(root);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect(); window.removeEventListener('resize', measure);
      input.style.removeProperty('--yard-composer-expanded-limit');
    };
  }, [scope, label, hostId, compact, expanded]);

  useLayoutEffect(() => {
    // The home project's async arrival resets the attachment context. Recover
    // after that destination is known, and whenever the context changes.
    if (!destinationKnown) return;
    recoveredFiles.current = draftFiles(scope);
    attachments.restore(recoveredFiles.current);
  }, [scope, projectId, hostId, destinationKnown]);

  useEffect(() => {
    const added = attachments.items.flatMap(({ file }) => file && (home || file.pastedText) &&
      !recoveredFiles.current.some(saved => saved.path === file.path) ? [file] : []);
    if (!added.length) return;
    recoveredFiles.current = [...recoveredFiles.current, ...added];
    void saveDraftFiles(scope, recoveredFiles.current).catch(console.error);
  }, [attachments.items, scope, home]);

  async function restorePastedText(id: string) {
    const editor = view.current;
    if (!editor || busy.current || editor.composing) return;
    const text = await attachments.readPastedText(id);
    if (text === undefined || view.current !== editor || busy.current || editor.composing) return;
    // Restoring appends after the existing request, including after reload when
    // the editor's default selection is at the start. Keep all paragraph breaks.
    const slice = content(text).slice(0);
    editor.dispatch(closeHistory(editor.state.tr).setSelection(Selection.atEnd(editor.state.doc)).replaceSelection(slice).scrollIntoView());
    editor.focus();
    removeAttachments([id]);
  }

  function removeAttachments(ids: readonly string[], sentPaths?: readonly string[]) {
    const paths = sentPaths ?? attachments.items.filter(item => ids.includes(item.id)).map(item => item.file?.path);
    const next = recoveredFiles.current.filter(file => !paths.includes(file.path));
    if (next.length !== recoveredFiles.current.length) {
      recoveredFiles.current = next;
      void saveDraftFiles(scope, next).catch(console.error);
    }
    attachments.remove(ids);
  }

  function prepareGeneratedImage(image: EditableImage): Promise<PromptAttachment> {
    const key = JSON.stringify([image.id, image.image]);
    let file = stagedImages.current.get(key);
    if (!file) {
      file = (async () => {
        const name = image.label + '.png';
        const source = image.image;
        const attachment = source.path !== undefined ? { name, path: source.path, image: true } : await (async () => {
          let blob: Blob;
          const data = /^data:(image\/[a-z0-9.+-]+)(;base64)?,([\s\S]*)$/i.exec(source.url!);
          if (data) {
            const bytes = data[2] ? Uint8Array.from(atob(data[3]!), character => character.charCodeAt(0))
              : new TextEncoder().encode(decodeURIComponent(data[3]!));
            blob = new Blob([bytes], { type: data[1] });
          } else {
            const response = await fetch(source.url!, { credentials: 'omit', referrerPolicy: 'no-referrer' });
            if (!response.ok) throw new Error('Could not prepare image attachment.');
            blob = await response.blob();
          }
          if (!blob.type.startsWith('image/')) throw new Error('Could not prepare image attachment.');
          return stageComposerFile(new File([blob], name, { type: blob.type }), hostId);
        })();
        return { ...attachment, image: true, generatedImage: { id: image.id, label: image.label, comments: [] } };
      })();
      stagedImages.current.set(key, file);
      void file.catch(() => { if (stagedImages.current.get(key) === file) stagedImages.current.delete(key); });
    }
    return file;
  }

  async function imageEdit(action: ImageEditAction) {
    const editor = view.current;
    if (!editor || status !== 'idle' || busy.current || queueBusy.current || blocked || attachments.pending) {
      throw new Error('Wait for the current message operation to finish.');
    }
    if (action.kind === 'edit') {
      if (!onSend || options.pending) throw new Error('The conversation is not ready to send an image edit.');
      busy.current = true; setStatus('sending'); setFailure(undefined);
      const id = crypto.randomUUID();
      const queued = !!stream && !!activeTurn && queue.mode === 'queue';
      try {
        const original = await prepareGeneratedImage(action.image);
        const files: PromptAttachment[] = [original];
        if (action.operation === 'remove') {
          if (!action.mask) throw new Error('Brush over what you want to remove.');
          const mask = await stageComposerFile(new File([action.mask], 'selection-mask.png', { type: 'image/png' }), hostId);
          files.push({ ...mask, generatedImage: { id: action.image.id + ':mask', label: 'Selection mask', comments: [] } });
        }
        if (view.current !== editor) throw new Error('The conversation changed before the image edit was sent.');
        const text = imageEditPrompt(action);
        if (!queued) {
          setPendingImageEdit(id);
          const latest = stream && mergeLiveTurns(historyTurns, stream.read()).at(-1);
          preparing.current = { id, doc: editor.state.doc, text: '', files: [] };
          pendingMessages.add(scope, { id, input: composerInput(text, files), startedAt: Date.now() / 1000,
            ...(activeTurn ? { turnId: activeTurn, after: latest?.items.at(-1)?.id } : { afterTurnId: latest?.id }) });
        }
        if (stream && activeTurn) {
          if (queued) await enqueueMessage(stream.threadId, text, files, hostId);
          else await steerTurn(stream.threadId, activeTurn, composerInput(text, files), hostId, id);
          queue.refresh();
        } else { const accepted = await onSend(text, options.draftPermission?.id, files, id, { turnTrigger: 'image_edit' }); await accepted?.(); }
        releasePreparation(id);
        setStatus('idle'); busy.current = false;
      } catch (error) {
        if (error instanceof WorkspaceRequestError && error.uncertain) {
          setStatus('uncertain'); setFailure('Delivery is unknown. Check the conversation before trying again.');
        } else {
          pendingMessages.remove(scope, id);
          if (preparing.current?.id === id) preparing.current = undefined;
          setPendingImageEdit(current => current === id ? undefined : current);
          setStatus('idle'); busy.current = false;
          setFailure(error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
      return;
    }
    busy.current = true; setStatus('sending');
    try {
      const groups = action.kind === 'comments' ? action.groups : action.images.map(image => ({ image, comments: [] }));
      const files = await Promise.all(groups.map(async group => ({ ...await prepareGeneratedImage(group.image),
        generatedImage: { id: group.image.id, label: group.image.label, comments: group.comments } })));
      if (view.current !== editor) throw new Error('The conversation changed before the image was attached.');
      attachments.replaceGenerated(files);
      recoveredFiles.current = [...attachments.items.flatMap(row => row.file && !row.file.generatedImage ? [row.file] : []), ...files];
      await saveDraftFiles(scope, recoveredFiles.current);
    } finally { busy.current = false; setStatus('idle'); }
    if (action.kind === 'comments' && action.submit && !await submit(false, recoveredFiles.current)) {
      throw new Error('The image comments were not confirmed. Review the conversation before trying again.');
    }
  }

  async function submit(reverseFollowUp = false, preparedFiles?: readonly PromptAttachment[]) {
    const editor = view.current;
    if (!editor || !onSend || status !== 'idle' || busy.current || queueBusy.current || blocked || options.pending || attachments.pending) return false;
    const doc = editor.state.doc;
    const text = promptText(doc);
    if ((!text.trim() && !attachments.items.length && !preparedFiles?.length) || editor.composing) return false;
    let foreignFile = false;
    doc.descendants(node => {
      if (node.type === schema.nodes.referenceMention && ['file', 'directory'].includes(node.attrs.kind) &&
          node.attrs.hostId && node.attrs.hostId !== hostId) foreignFile = true;
    });
    if (foreignFile) {
      setFailure('A referenced file belongs to another host. Remove it or switch back to that host.'); return false;
    }
    busy.current = true;
    setStatus('sending'); setFailure(undefined);
    const sent = attachments.items;
    const files = preparedFiles ?? sent.flatMap(row => row.file ? [row.file] : []);
    const sentIds = [...sent.map(row => row.id), ...(preparedFiles?.flatMap(file =>
      file.generatedImage ? ['image-playground:' + file.generatedImage.id] : []) ?? [])];
    let imageNumber = 0;
    const commentGroups = files.flatMap(file => {
      if (!file.image) return [];
      imageNumber++;
      return file.generatedImage ? [{ image: { id: file.generatedImage.id, label: file.generatedImage.label,
        image: { path: file.path, name: file.name } }, comments: file.generatedImage.comments, imageNumber }] : [];
    });
    const submittedText = imageCommentPrompt(commentGroups, text);
    const submissionOptions: SubmissionOptions | undefined = files.some(file => file.generatedImage) || options.mode === 'plan'
      ? { ...(files.some(file => file.generatedImage) ? { turnTrigger: 'image_edit' as const } : {}),
        ...(options.mode === 'plan' ? { collaborationMode: 'plan' as const } : {}) } : undefined;
    const clientUserMessageId = crypto.randomUUID();
    const mode = reverseFollowUp ? queue.mode === 'queue' ? 'steer' : 'queue' : queue.mode;
    const queued = !!stream && (!!activeTurn || editingQueued) && (editingQueued || mode === 'queue');
    if (!queued) {
      if (files.some(file => file.generatedImage)) setPendingImageEdit(clientUserMessageId);
      const latest = stream && mergeLiveTurns(historyTurns, stream.read()).at(-1);
      preparing.current = { id: clientUserMessageId, doc, text, files };
      pendingMessages.add(scope, { id: clientUserMessageId, input: composerInput(submittedText, files), startedAt: Date.now() / 1000,
        ...(activeTurn ? { turnId: activeTurn, after: latest?.items.at(-1)?.id } : { afterTurnId: latest?.id }) });
      recoveredFiles.current = [...recoveredFiles.current, ...files.filter(file => !recoveredFiles.current.some(row => row.path === file.path))];
      void saveDraftFiles(scope, recoveredFiles.current).catch(console.error);
      editor.dispatch(closeHistory(editor.state.tr).delete(0, doc.content.size));
      attachments.remove(sentIds);
    }
    try {
      let accepted: void | (() => void | Promise<void>) = undefined;
      if (stream && (activeTurn || editingQueued)) {
        if (queued) await enqueueMessage(stream.threadId, submittedText, files, hostId);
        else await steerTurn(stream.threadId, activeTurn!, composerInput(submittedText, files), hostId, clientUserMessageId);
        queue.refresh();
        setEditingQueued(false);
      } else accepted = await onSend(submittedText, options.draftPermission?.id, files, clientUserMessageId, submissionOptions);
      rememberPrompt(historyScope, doc);
      // A later edit or a different workspace must not be cleared by this reply.
      if (queued && view.current === editor && editor.state.doc.eq(doc)) editor.dispatch(editor.state.tr.delete(0, doc.content.size));
      removeAttachments(sentIds, files.map(file => file.path));
      releasePreparation(clientUserMessageId);
      if (!stream) pendingMessages.remove(scope, clientUserMessageId);
      setStatus('idle'); busy.current = false;
      // Transport has already accepted the message. A UI/draft handoff failure
      // must not restore that submitted message as an unsent request.
      try { await accepted?.(); }
      catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
      return true;
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.uncertain) {
        setStatus('uncertain');
        setFailure('Delivery is unknown. Check the conversation before trying again.');
      } else {
        if (!queued) {
          pendingMessages.remove(scope, clientUserMessageId);
          preparing.current = undefined;
          setPendingImageEdit(current => current === clientUserMessageId ? undefined : current);
          if (view.current === editor) {
            const current = editor.state.doc;
            const recovered = promptText(current).trim() ? schema.node('doc', null, doc.content.append(current.content)) : doc;
            const transaction = closeHistory(editor.state.tr).replaceWith(0, current.content.size, recovered.content);
            editor.dispatch(transaction.setSelection(Selection.atEnd(transaction.doc)));
            attachments.restore(files);
          }
        }
        setFailure(error instanceof Error ? error.message : String(error));
        setStatus('idle'); busy.current = false;
      }
      return false;
    }
  }

  async function runQueue(run: (current: () => boolean) => Promise<void>) {
    const editor = view.current;
    if (!editor || status !== 'idle' || busy.current || queueBusy.current) return;
    queueBusy.current = true;
    setQueuePending(true);
    setFailure(undefined);
    try { await run(() => view.current === editor); }
    catch (error) {
      setFailure(error instanceof WorkspaceRequestError && error.uncertain
        ? 'The host may have applied the queue change. Review the current queue before trying again.'
        : error instanceof Error ? error.message : String(error));
    } finally {
      queueBusy.current = false;
      setQueuePending(false);
      queue.refresh();
    }
  }

  async function editQueued(item: QueuedSubmission, current: () => boolean) {
    if (!stream) return;
    const prompt = queuedPrompt(item);
    if (!prompt.editable) return;
    const { deleted } = await deleteQueuedSubmission(stream.threadId, item.id, hostId);
    if (!deleted) throw new Error('This message is no longer queued.');
    const editor = current() ? view.current : null;
    if (!editor) {
      // A native deletion may commit after this workspace has been closed.
      // Preserve the recovered prompt (including attached paths) for reopening.
      await recoverQueuedDraft(scope, item);
      return;
    }
    const { state } = editor;
    const previous = promptText(state.doc);
    const next = content([previous, prompt.text].filter(Boolean).join('\n\n'));
    const transaction = closeHistory(state.tr).replaceWith(0, state.doc.content.size, next.content);
    editor.dispatch(transaction.setSelection(Selection.atEnd(transaction.doc)));
    editor.dispatch(closeHistory(editor.state.tr));
    attachments.restore(prompt.attachments);
    recoveredFiles.current = [...recoveredFiles.current, ...prompt.attachments.filter(file => !recoveredFiles.current.some(row => row.path === file.path))];
    await saveDraftFiles(scope, recoveredFiles.current);
    setEditingQueued(true);
    editor.focus();
  }

  async function respondToPlan(text?: string, collaborationMode?: 'plan' | 'default') {
    if (!stream || !onSend || status !== 'idle' || busy.current || queueBusy.current || blocked || options.pending) {
      throw new Error('Wait for the current message operation to finish.');
    }
    busy.current = true; setStatus('sending');
    const id = crypto.randomUUID();
    if (text) pendingMessages.add(scope, { id, input: composerInput(text, []), startedAt: Date.now() / 1000,
      afterTurnId: mergeLiveTurns(historyTurns, stream.read()).at(-1)?.id });
    try {
      if (text) {
        const accepted = await onSend(text, undefined, [], id, { collaborationMode,
          turnTrigger: collaborationMode === 'default' ? 'plan_implementation' : 'plan_feedback' });
        await accepted?.();
      } else await setConversationMode(stream.threadId, 'default', stream.hostId);
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.uncertain) {
        pendingMessages.markUnknown(scope, id, 'delivery');
        await persistUnknownDelivery(scope);
      } else pendingMessages.remove(scope, id);
      throw error;
    } finally { busy.current = false; setStatus('idle'); }
  }

  function retrySidechatCreation() {
    if (unknownDelivery?.deliveryUnknown !== 'creation') return;
    const held = preparing.current, editor = view.current;
    preparing.current = undefined;
    if (held?.id === unknownDelivery.id && editor) {
      const current = editor.state.doc;
      const recovered = promptText(current).trim() ? schema.node('doc', null, held.doc.content.append(current.content)) : held.doc;
      const transaction = closeHistory(editor.state.tr).replaceWith(0, current.content.size, recovered.content);
      editor.dispatch(transaction.setSelection(Selection.atEnd(transaction.doc)));
      attachments.restore(held.files);
    }
    pendingMessages.remove(scope, unknownDelivery.id);
    busy.current = false; setStatus('idle'); setFailure(undefined);
    editor?.focus();
  }

  const hasInput = populated || attachments.items.length > 0;
  const followUp = stream && (activeTurn || editingQueued) ? editingQueued || queue.mode === 'queue' ? 'Queue' : 'Steer' : 'Send message';
  return <form ref={form} className="min-w-0 w-full" data-codex-composer-root="" data-composer-placement={home ? 'home' : 'thread'}
    data-composer-expanded={!compact && expanded || undefined}
    data-image-preview-composer={imagePlacement ? '' : undefined} data-image-preview-compact={imagePlacement && compact ? '' : undefined}
    data-async-question-open={compact || undefined}
    onSubmit={event => { event.preventDefault(); void submit(); }}
    onPasteCapture={event => {
      if (blocked) return;
      const text = event.clipboardData.getData('text/plain');
      if (!stream && status !== 'idle' && (text.length >= pastedTextThreshold || event.clipboardData.files.length)) {
        event.preventDefault(); return;
      }
      const editor = view.current;
      if (text.length >= pastedTextThreshold && editor && !editor.composing && event.target instanceof Element && editor.dom.contains(event.target)) {
        event.preventDefault();
        attachments.addPastedText(text);
        if (!editor.state.selection.empty) editor.dispatch(closeHistory(editor.state.tr).deleteSelection());
        return;
      }
      const files = Array.from(event.clipboardData.files);
      if (!files.length || text.trim()) return;
      event.preventDefault();
      attachments.add(files);
    }}
    onDragOver={event => { if (event.dataTransfer.types.some(type => type === 'Files' || type === composerReferenceMime)) event.preventDefault(); }}
    onDropCapture={event => {
      if (event.dataTransfer.types.includes(composerReferenceMime)) {
        event.preventDefault(); event.stopPropagation();
        if (blocked || status !== 'idle') return;
        const reference = readDroppedComposerReference(event.dataTransfer.getData(composerReferenceMime), hostId);
        if (reference) insertReference(reference);
        else setFailure('This file cannot be referenced in this conversation. Check its host.');
        return;
      }
      if (blocked) return;
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      if (!stream && status !== 'idle') return;
      attachments.add(files);
    }}>
    {stream && <TurnPlanControls stream={stream} historyTurns={historyTurns}
      blocked={!!blocked || options.pending || queuePending || status !== 'idle' || !onSend}
      showProposal={options.settings?.values.collaborationMode !== 'default'}
      onImplement={text => respondToPlan('Implement the following plan:\n' + text, 'default')}
      onFeedback={text => respondToPlan(text, 'plan')} onDismiss={() => respondToPlan()} />}
    {attachments.items.some(row => row.file?.audio) && <p className="text-xs text-token-text-secondary" role="status">
      Audio files require a model that supports audio input. Use Dictate for speech to text.
    </p>}
    {(unknownDelivery || failure || options.failure || attachments.error || queue.items.length > 0 && queue.error) &&
      <p className="yard-source-composer-error" role="alert">{unknownDelivery?.deliveryUnknown === 'creation'
        ? 'The side chat creation result is unknown. Your message has not been sent. Check Side chats before trying again.'
        : unknownDelivery ? 'Delivery is unknown. Waiting for the conversation receipt before another message can be sent.'
        : failure ?? options.failure ?? attachments.error ?? queue.error}</p>}
    {unknownDelivery?.deliveryUnknown === 'creation' && <button type="button" onClick={retrySidechatCreation}>
      Retry creating side chat
    </button>}
    {!home && <ComposerChanges stream={stream} activeTurn={activeTurn} history={historyTurns}
      open={openChanges} fallback={<FullAccessNotice options={options} />} />}
    {projects && <ProjectRail {...projects} />}
    {stream && !blocked && <QueuedMessages items={queue.items} mode={queue.mode} active={!!activeTurn}
      paused={latestStatus === 'interrupted'} disabled={queuePending || status !== 'idle' || !!queue.error}
      setMode={mode => void runQueue(() => queue.setMode(mode))}
      edit={item => void runQueue(current => editQueued(item, current))}
      discard={item => void runQueue(async () => { await deleteQueuedSubmission(stream.threadId, item.id, hostId); })}
      reorder={ids => void runQueue(async () => { await reorderQueuedSubmissions(stream.threadId, ids, hostId); })}
      openSidechat={openQueuedSidechat && (item => void runQueue(() => openQueuedSidechat(item)))}
      send={item => void runQueue(async current => {
        if (activeTurn) {
          await steerTurn(stream.threadId, activeTurn, item.input, hostId, item.clientUserMessageId, item.responsesapiClientMetadata);
          const { deleted } = await deleteQueuedSubmission(stream.threadId, item.id, hostId).catch(() => ({ deleted: false }));
          if (!deleted) throw new Error('The follow-up was sent. Check whether it still appears in the queue.');
        } else {
          const { turn } = await startQueuedSubmission(stream.threadId, item.id, hostId, current, item.input);
          if (current()) stream.acknowledge(turn);
        }
      })} />}
    {!blocked && goal.goal && goal.goal.status !== 'complete' && openGoal && stream &&
      <ConversationGoal controller={goal} onEdit={() => openGoal(stream.threadId, hostId)} />}
    {request && <TurnRequestCard key={JSON.stringify([request.hostId, request.threadId, request.id])}
      request={request} edit={requestedEdit} interrupt={turnId => {
        void stop(turnId).catch(error => setFailure(error instanceof Error ? error.message : String(error)));
      }} />}
    <AsyncQuestionPanel hidden={!!blocked} />
    {commandMenu.menu}
    {commandDialog && <PageDialog title={commandDialog === 'mcp' ? 'MCP servers' : 'Conversation status'} close={() => setCommandDialog(undefined)}>
      {commandDialog === 'mcp' ? <Suspense fallback={<p role="status">Loading MCP servers…</p>}><ComposerMcp hostId={hostId} /></Suspense> : <>
        <p>Chat ID: {stream?.threadId ?? 'New chat'}</p><p>Host: {hostId}</p>
        <p>Model: {options.settings?.values.model ?? 'Loading…'}</p>
        <p>Context usage: {usage.contextUsage.percent == null ? 'Not available yet' : Math.round(usage.contextUsage.percent) + '%'}</p>
        {usage.error ? <p role="alert">{usage.error}</p> : <AccountUsageSummary rateLimits={usage.rateLimits} selectedModel={options.settings?.values.model} />}
      </>}
    </PageDialog>}
    <div hidden={!!blocked} className="_ComposerLayoutRoot_5est5_2 gap-2" data-composer-layout={layout} data-composer-padding-variant="none"
      data-composer-radius-variant="default" data-composer-density="default" data-composer-surface-overflow="visible"
      data-composer-surface-variant="default" data-composer-utility-bar-variant={home ? 'home' : undefined}>
      <div className="_ComposerLayoutBody_5est5_2" data-composer-layout={layout} data-composer-body="">
        {!!attachments.items.length && <div className="yard-source-attachment-row" data-composer-attachments="" data-composer-spacing="default" data-visible-attachments="">
          {attachments.items.map(row => <AttachmentCard key={row.id} name={row.name} file={row.file} hostId={hostId}
            source={row.source}
            error={row.error} retry={() => attachments.retry(row.id)}
            pastedText={row.pastedText ?? row.file?.pastedText}
            restoreText={status === 'idle' ? () => restorePastedText(row.id) : undefined}
            remove={() => removeAttachments([row.id])} />)}
        </div>}
        <div className="_ComposerLayoutInput_5est5_2 flex-grow overflow-y-auto" data-composer-layout={layout} data-composer-spacing="default"
          data-composer-input-variant="default" data-composer-input="">
          <div ref={mount} id={editorId} className="text-size-chat leading-[var(--composer-editor-line-height,1.35)] min-h-[var(--composer-editor-min-height,2.5rem)] _RichTextInput_1ev2o_1 _composer_ilwj8_1"
            data-rich-text-layout={layout} data-composer-input-layout={layout} />
        </div>
        <div className="yard-source-composer-footer">
          <AttachmentPicker key={projectId ?? scope} add={attachments.add} disabled={commandDisabled} picker={attachmentPicker}
            folderPicker={folderPicker} open={commandMenu.open} opened={commandMenu.opened} />
          <ComposerToolbar ref={toolbar} key={stream?.threadId ?? projectId ?? 'new'} options={options} usage={usage} disabled={status !== 'idle' || !!draftSource && !stream} />
          {options.mode === 'plan' && <button type="button" className="yard-source-plan-mode" aria-label="Turn off plan mode"
            disabled={commandDisabled || settingsDisabled || !!activeTurn} onClick={() => void options.chooseMode('default')}>Plan <X size={12} aria-hidden /></button>}
          {!compact && (expandable || expanded) && <button type="button" className="yard-source-composer-expand"
            aria-label={expanded ? 'Collapse text input' : 'Expand text input'} title={expanded ? 'Collapse text input' : 'Expand text input'}
            aria-expanded={expanded} aria-controls={editorId} onMouseDown={event => event.preventDefault()}
            onClick={() => setExpanded(value => !value)}>
            {expanded ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
          </button>}
          <DictationButton className="yard-source-dictate" scope={JSON.stringify([scope, hostId])} disabled={commandDisabled}
            onText={text => dictationBuffer.current?.append(text)} />
          {activeTurn && !hasInput ? <button type="button" title="Stop generating" aria-label="Stop generating" className="yard-source-send"
            disabled={stopping === activeTurn} onClick={() => void stop(activeTurn).catch(error =>
              setFailure(error instanceof Error ? error.message : String(error)))}>
            <Square size={10} fill="currentColor" aria-hidden="true" />
          </button> : <button type="submit" title={followUp} aria-label={followUp} className="yard-source-send"
            disabled={!onSend || !hasInput || queuePending || status !== 'idle' || options.pending || attachments.pending}
            aria-busy={status === 'sending'}>
            <ArrowUp size={16} aria-hidden="true" />
          </button>}
        </div>
      </div>
    </div>
  </form>;
}
