import { AtSign, Bot, ChevronDown, Diff, Folders, MessageSquare, MessageSquarePlus, SquareTerminal, Workflow } from 'lucide-react';
import { WorkspaceIcon } from './workspace-icon.tsx';
import { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Ref, RefObject } from 'react';
import type { ThreadSummary, TurnSummary } from '../../lib/codex-protocol.ts';
import { mergeSidechats } from '../native/sidechat-thread-view.ts';
import { Composer, moveComposerDraft, persistUnknownDelivery, recoverQueuedDraft, type ComposerHandle, type ComposerImageAttachments } from './composer.tsx';
import { Transcript, useConversation } from './conversation.tsx';
import { AsyncQuestionsProvider } from './async-questions.tsx';
import type { ConversationView } from './conversation.tsx';
import { deleteQueuedSubmission, forkSidechat, listSidechats, renameThread, resumeThread, sendExistingThread, sidechats, submitTransferredInput,
  WorkspaceRequestError, type QueuedSubmission } from './host.ts';
import { browserAtoms, writeAtom } from './host.ts';
import { Outputs } from './outputs.tsx';
import { attachmentOutput, type OutputFile, type OutputType, type PluginMention } from './output-types.ts';
import { SourcesPanel, SourcesSummary } from './conversation-sources.tsx';
import { useConversationAssets } from './use-conversation-assets.ts';
import { composerInput, type PromptAttachment } from './composer-input.ts';
import { conversationScope, pendingMessages } from './pending-messages.ts';
import { FileTypeIcon } from './file-type-icon.tsx';
import { mergeLiveTurns, TurnStream } from './turn-stream.ts';
import { AgentLink, subagentTitle, type OpenSubagent } from './turn-agents.tsx';
import { TurnChangesPanel, type OpenTurnChanges } from './turn-changes-view.tsx';
import { NewTab, newTabMenu } from './new-tab-tools.tsx';
import { TerminalPanel, type WorkspaceTerminalSession } from './terminal-panel.tsx';
import { WorkspaceFiles } from './workspace-files.tsx';
import { BrowserTab, BrowserTabTitle, newTabAddress, parseBrowserAddress, type WorkspaceBrowserView } from './browser-tab.tsx';
import { IabBrowserPanel } from '../browser-reuse/iab-panel.tsx';
import { requestIabBrowser } from './host.ts';
import { WorkspaceSplitter } from './workspace-splitter.tsx';
import { McpAppTabContent, type McpAppTab } from './mcp-app.tsx';
import type { ChromeWindow } from '../browser-reuse/browser-bridge.ts';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { openClientBrowser } from '../native/client-browser.ts';
import './tool-tabs.css';
import { ConversationGoalEditor, useConversationGoal } from './conversation-goal.tsx';
import { GoalIcon } from './conversation-goal-icons.tsx';
import { SummarySection } from './summary-section.tsx';
import { extractGeneratedImages, type EditableImage } from './image-edit-model.ts';
import { FloatingChat, readFloatingChat } from './floating-chat.tsx';
import { isBlockingRequest, useTurnRequest } from './turn-requests.tsx';
import { ScopedComposerContext } from './composer-context.tsx';
import type { ComposerReference } from './composer-references.ts';

const GeneratedImageEditor = lazy(() => import('./generated-image-editor.tsx'));
type ImageEditorTarget = { composer(): ComposerHandle | null; stream: TurnStream; turns?: readonly TurnSummary[];
  readHistory?(): readonly TurnSummary[] | undefined; title?: string; ownerTabId?: string };
type ImageEditorTool = { kind: 'image-editor'; target: ImageEditorTarget; images: readonly EditableImage[]; selectedId: string };
const emptyImageAttachments: ComposerImageAttachments = { images: [], comments: [] };

function ImageEditorTab({ tool, visible, select, openImage }: {
  tool: ImageEditorTool; visible: boolean; select(id: string): void; openImage(image: EditableImage, hostId: string): void;
}) {
  const { target } = tool;
  const live = useSyncExternalStore(target.stream.subscribe, target.stream.read);
  const history = target.readHistory?.() ?? target.turns;
  const known = useRef(new Map(tool.images.map(image => [image.id, image])));
  const images = useMemo(() => {
    for (const image of tool.images) known.current.set(image.id, image);
    for (const turn of mergeLiveTurns(history, live)) for (const image of extractGeneratedImages(turn.items, turn.id, turn.startedAt ?? undefined)) known.current.set(image.id, image);
    return [...known.current.values()].map((image, index) => ({ ...image, label: 'Generated image ' + (index + 1) }));
  }, [tool.images, history, live]);
  const subscribe = useCallback((listener: () => void) => target.composer()?.subscribeImageAttachments(listener) ?? (() => {}), [target]);
  const snapshot = useCallback(() => target.composer()?.imageAttachments() ?? emptyImageAttachments, [target]);
  const attached = useSyncExternalStore(subscribe, snapshot);
  const loading = useMemo(() => {
    const pending = mergeLiveTurns(history, live).flatMap(turn => turn.items.flatMap(item =>
      item.type === 'imageGeneration' && (item.status === 'inProgress' || item.status === 'in_progress') && !images.some(image => image.id === item.id)
        ? [{ id: item.id, turnId: turn.id, startedAt: turn.startedAt ?? undefined }] : []));
    if (attached.pendingEditId && !pending.length) pending.push({ id: 'optimistic-image-edit:' + attached.pendingEditId,
      turnId: attached.pendingEditId, startedAt: undefined });
    return pending;
  }, [history, live, images, attached.pendingEditId]);
  const seen = useRef(new Set(tool.images.map(image => image.id)));
  useEffect(() => {
    const all = [...images, ...loading], newest = all.filter(image => !seen.current.has(image.id)).at(-1);
    for (const image of all) seen.current.add(image.id);
    if (newest && visible) select(newest.id);
  }, [images, loading, visible, select]);
  return <Suspense fallback={null}><GeneratedImageEditor images={images} selectedId={tool.selectedId} hostId={target.stream.hostId}
    loadingImages={loading}
    visible={visible} onSelectImage={select} attachedImages={attached.images} attachedComments={attached.comments}
    onOpenImage={image => openImage(image, target.stream.hostId)}
    onAction={async action => {
      const composer = target.composer();
      if (!composer) throw new Error('The editor is not ready.');
      await composer.imageEdit(action);
    }} /></Suspense>;
}

const fallbackTitle = (index: number) => index === 1 ? 'Side chat' : 'Side chat ' + index;
type Tool = { kind: 'new'; placeholder?: boolean; working?: boolean; error?: string } | { kind: 'draft-chat' } | { kind: 'chat'; view: ConversationView; error?: string } |
  { kind: 'agent'; view: ConversationView; title: string } |
  { kind: 'output'; file: OutputFile; reveal?: number } | { kind: 'terminal'; session: WorkspaceTerminalSession; number: number } |
  { kind: 'files'; cwd: string; query?: string; file?: OutputFile } | { kind: 'browser'; view: WorkspaceBrowserView } | { kind: 'iab' } |
  { kind: 'changes'; turnId: string; expanded: boolean } | { kind: 'sources' } | { kind: 'mcp-app'; app: McpAppTab } |
  { kind: 'goal'; threadId: string; hostId: string } | { kind: 'image-preview'; image: EditableImage; hostId: string } | ImageEditorTool;
type ToolTab = { id: string; tool: Tool };

function DraftSidechat({ source, promote }: { source: TurnStream; promote(view: ConversationView): void }) {
  const scope = 'sidechat-draft:' + source.hostId + ':' + source.threadId;
  const child = useRef<ConversationView | undefined>(undefined);
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const promoted = (event: Event) => {
      const detail = (event as CustomEvent<{ scope: string; view: ConversationView }>).detail;
      if (detail?.scope === scope) promote(detail.view);
    };
    window.addEventListener('yard-sidechat-draft-promoted', promoted);
    return () => {
      alive.current = false;
      window.removeEventListener('yard-sidechat-draft-promoted', promoted);
      if (child.current && !sending.current) void moveComposerDraft(scope, conversationScope(child.current.stream.threadId, source.hostId)).catch(console.error);
      child.current?.stream.disconnect();
    };
  }, []);
  async function handoff(view: ConversationView) {
    try { await moveComposerDraft(scope, conversationScope(view.stream.threadId, source.hostId)); }
    finally { sending.current = false; if (!alive.current) view.stream.disconnect(); }
    // A draft may have been reopened while its original first send was pending.
    // The stable parent scope lets that new surface receive the same child.
    window.dispatchEvent(new CustomEvent('yard-sidechat-draft-promoted', { detail: { scope, view } }));
  }
  return <>
    <div className="yard-source-sidechat-draft"><p>Start a side chat</p></div>
    <div className="yard-source-composer">
      <Composer scope={scope} label="Work with Codex" draftSource={source}
        onSend={async (text, _permission, attachments, clientUserMessageId, options) => {
          sending.current = true;
          try {
            if (!child.current) {
              const thread = await forkSidechat(source.threadId, () => true, source.hostId);
              child.current = { stream: new TurnStream(thread.id, source.hostId), seed: { thread, turns: [], nextCursor: null } };
              child.current.stream.connect();
              // A fork can inherit its parent's name. Initialize only on creation,
              // so a failed first send never overwrites a later user/model title.
              const title = text.trim().split('\n')[0]!.slice(0, 240) || attachments[0]?.name;
              if (title) { await renameThread(thread.id, title, source.hostId); thread.name = title; }
            }
            const view = child.current;
            const { turn } = await sendExistingThread(view.stream.threadId, text, () => true, attachments, source.hostId, clientUserMessageId, options);
            view.stream.acknowledge(turn);
            pendingMessages.move(scope, conversationScope(view.stream.threadId, source.hostId), clientUserMessageId, turn.id);
            return () => handoff(view);
          } catch (error) {
            if (error instanceof WorkspaceRequestError && error.uncertain) {
              pendingMessages.markUnknown(scope, clientUserMessageId, child.current ? 'delivery' : 'creation');
              if (child.current) {
                const view = child.current, target = conversationScope(view.stream.threadId, source.hostId);
                pendingMessages.move(scope, target, clientUserMessageId);
                pendingMessages.confirm(target, view.stream.read());
                await persistUnknownDelivery(target);
                return () => handoff(view);
              }
              await persistUnknownDelivery(scope);
            } else if (!alive.current && child.current) {
              await handoff(child.current);
            }
            sending.current = false;
            if (!alive.current) child.current?.stream.disconnect();
            throw error;
          }
        }} />
    </div>
  </>;
}

function Sidechat({ view, transferError, openOutput, openSubagent, openPage, openGoal, openImages, tabId }: {
  view: ConversationView; transferError?: string; openOutput(file: OutputFile): void; openSubagent: OpenSubagent; openPage(url: string): void;
  openGoal(threadId: string, hostId: string): void;
  tabId: string; openImages(images: readonly EditableImage[], selectedId: string, target: ImageEditorTarget): void;
}) {
  const { page, fault, more } = useConversation(view);
  const imageHistory = useRef(page?.turns);
  imageHistory.current = page?.turns;
  const composer = useRef<ComposerHandle>(null);
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { stream } = view;
  return <AsyncQuestionsProvider stream={stream} history={page?.turns}>
    <ScopedComposerContext scope={conversationScope(stream.threadId, stream.hostId)} hostId={stream.hostId} threadId={stream.threadId}
      insertReference={reference => composer.current?.insertReference(reference)} appendPrompt={text => composer.current?.appendPrompt(text)}>
    {(transferError || fault) && <p role="alert">{transferError ?? fault}</p>}
    <WorkspaceOutputLinks value={{ cwd: page?.thread?.cwd ?? '', hostId: stream.hostId, threadId: stream.threadId, open: openOutput, openPage,
      appendPrompt: text => composer.current?.appendPrompt(text),
      openImages: (images, selectedId) => openImages(images, selectedId, { composer: () => composer.current, stream, turns: page?.turns,
        readHistory: () => imageHistory.current, title: page?.thread?.name ?? undefined, ownerTabId: tabId }) }}>
    <Transcript page={page} stream={stream} more={more} label="Side chat conversation" openSubagent={openSubagent}
      onFollowup={text => composer.current?.appendPrompt(text, 'followup')}
      stop={turnId => composer.current?.stop(turnId) ?? Promise.resolve()}
      runMessageEdit={run => composer.current?.runMessageEdit(run) ?? Promise.reject(new Error('The editor is not ready.'))} />
    </WorkspaceOutputLinks>
    <div className="yard-source-composer">
      <Composer ref={composer} scope={stream.hostId === 'local' ? stream.threadId : stream.hostId + ':' + stream.threadId}
        label="Work with Codex" stream={stream} historyTurns={page?.turns} openGoal={openGoal}
        onSend={page ? async (text, _permission, attachments, clientUserMessageId, options) => {
          const { turn } = await sendExistingThread(stream.threadId, text, () => alive.current, attachments, stream.hostId, clientUserMessageId, options);
          if (alive.current) stream.acknowledge(turn);
        } : undefined} />
    </div>
    </ScopedComposerContext>
  </AsyncQuestionsProvider>;
}

function GoalTab({ threadId, hostId }: { threadId: string; hostId: string }) {
  const controller = useConversationGoal(threadId, hostId);
  return <ConversationGoalEditor key={`${hostId}:${threadId}:${controller.goal?.objective ?? ''}`} controller={controller} />;
}

export type ConversationPanelsHandle = {
  createSidechat(): void;
  openQueuedSidechat(item: QueuedSubmission): Promise<void>;
  openOutput(file: OutputFile): void;
  revealOutput(file: OutputFile): void;
  openPage(url: string): void;
  openSubagent: OpenSubagent;
  openChanges: OpenTurnChanges;
  openMcpApp(app: McpAppTab): void;
  closeMcpApp(id: string): void;
  openGoal(threadId: string, hostId: string): void;
  openImages(images: readonly EditableImage[], selectedId: string, target: ImageEditorTarget): void;
};
export function ConversationPanels({ ref, parentId, hostId, title, workspace, createOutput, attachSource, insertPlugin, appendPrompt, insertReference, cwd, turns, stream, subagents, openBottomTerminal }: {
  ref?: Ref<ConversationPanelsHandle>;
  parentId: string; hostId: string; workspace: RefObject<HTMLDivElement | null>;
  title?: string;
  createOutput(type: OutputType): void;
  attachSource(): void;
  insertPlugin(mention: PluginMention): void;
  appendPrompt(text: string): void;
  insertReference?(reference: ComposerReference): void;
  cwd?: string;
  turns?: TurnSummary[];
  stream?: TurnStream;
  subagents: ReadonlyMap<string, ThreadSummary>;
  openBottomTerminal(): void;
}) {
  const summaryId = useId(), tabId = useId();
  const browserStateKey = 'yard-source-browser-tabs:' + hostId + ':' + parentId;
  const [savedBrowserState] = useState(() => {
    const value = browserAtoms()[browserStateKey] as { tabs?: { id?: unknown; url?: unknown }[]; selected?: string; visible?: boolean; expanded?: boolean } | undefined;
    const bridge = (window as ChromeWindow).workbenchChrome;
    const entries = bridge && Array.isArray(value?.tabs) ? value.tabs.filter((row): row is { id: string; url: string } =>
      !!row && typeof row.id === 'string' && typeof row.url === 'string' && !!parseBrowserAddress(row.url)) : [];
    return { tabs: entries.map(({ id }) => ({ id, tool: { kind: 'browser', view: { bridge: bridge!, target: {
      conversationId: hostId === 'local' ? parentId : hostId + ':' + parentId, browserTabId: id,
    } } } } satisfies ToolTab)), entries, selected: value?.selected, visible: value?.visible === true, expanded: value?.expanded === true };
  });
  const [inline, setInline] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [tabs, setTabs] = useState<ToolTab[]>(savedBrowserState.tabs);
  const [selected, setSelected] = useState<string | undefined>(savedBrowserState.selected);
  const [tabVisible, setTabVisible] = useState(savedBrowserState.visible);
  const [toolsExpanded, setToolsExpanded] = useState(savedBrowserState.expanded);
  const [activeSurface, setActiveSurface] = useState<'main' | 'tool'>('tool');
  const [closing, setClosing] = useState<{ tab: ToolTab; expanded: boolean }>();
  const paneRatio = useRef<number>(undefined);
  const alive = useRef(false);
  const opening = useRef(new Map<string, symbol>());
  const fileLeaveGuards = useRef(new Map<string, () => boolean | Promise<boolean>>());
  function registerFileLeave(id: string, guard: () => boolean | Promise<boolean>) {
    fileLeaveGuards.current.set(id, guard);
    return () => { if (fileLeaveGuards.current.get(id) === guard) fileLeaveGuards.current.delete(id); };
  }
  const terminalNumber = useRef(0);
  const summaryTrigger = useRef<HTMLButtonElement>(null);
  const summarySurface = useRef<HTMLElement>(null);
  const rightTrigger = useRef<HTMLButtonElement>(null);
  const rightPane = useRef<HTMLElement>(null);

  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    for (const entry of savedBrowserState.entries) {
      const view = savedBrowserState.tabs.find(tab => tab.id === entry.id)!.tool.view;
      view.bridge.enableEmbeddedPages();
      view.bridge.setConversationHost(view.target.conversationId, hostId);
      view.bridge.commandEmbeddedPage(view.target, { type: 'navigate', url: entry.url });
    }
  }, [savedBrowserState, hostId]);
  useEffect(() => {
    const browsers = tabs.flatMap(tab => tab.tool.kind === 'browser' ? [{ id: tab.id, view: tab.tool.view }] : []);
    const persist = () => {
      const entries = browsers.map(({ id, view }) => ({ id, url: view.bridge.embeddedPage(view.target).url }));
      // Persist source URLs; HTTPS forwarding leases are resolved again by the host.
      void writeAtom(browserStateKey, { tabs: entries, selected,
        visible: tabVisible && entries.some(tab => tab.id === selected), expanded: toolsExpanded }).catch(() => {});
    };
    persist();
    const releases = browsers.map(({ view }) => view.bridge.subscribePage(view.target, persist));
    return () => { for (const release of releases) release(); };
  }, [tabs, selected, tabVisible, toolsExpanded, browserStateKey]);
  useEffect(() => {
    if (!workspace.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setInline(entry!.contentRect.width >= 1096);
      setNarrow(entry!.contentRect.width < 768);
    });
    observer.observe(workspace.current);
    return () => observer.disconnect();
  }, [workspace]);

  const subscribe = useCallback((listener: () => void) => sidechats.subscribe(hostId, parentId, listener), [hostId, parentId]);
  const read = useCallback(() => sidechats.snapshot(hostId, parentId), [hostId, parentId]);
  const branch = useSyncExternalStore(subscribe, read);
  const parentStream = useMemo(() => stream ?? new TurnStream(parentId, hostId), [stream, parentId, hostId]);
  const supported = sidechats.supportsHost(hostId);
  const activeTab = tabs.find(row => row.id === selected) ?? tabs.at(-1);
  const tab = activeTab ?? closing?.tab;
  const expanded = activeTab ? activeTab.tool.kind === 'changes' ? activeTab.tool.expanded : toolsExpanded : closing?.expanded ?? false;
  const rightOpen = !!activeTab && tabVisible;
  const mainSelected = expanded && activeSurface === 'main';
  const mainTabId = tabId + '-main';
  const mainPanelId = tabId + '-main-panel';
  const mainLabel = title?.trim() || 'Main chat';
  const renderTabs = closing && !tabs.some(row => row.id === closing.tab.id) ? [...tabs, closing.tab] : tabs;
  const keepMainComposer = expanded && !mainSelected && !!tab && !['chat', 'draft-chat', 'agent', 'terminal', 'image-preview', 'image-editor'].includes(tab.tool.kind);
  const preserveMainComposer = keepMainComposer || rightOpen && !mainSelected && tab?.tool.kind === 'image-editor' && !tab.tool.target.ownerTabId;
  const [floatingSurface, setFloatingSurface] = useState<HTMLElement>();
  const floatingScope = hostId + ':' + parentId;
  const [floatingState, setFloatingState] = useState(() => readFloatingChat(floatingScope));
  const floatingRequest = useTurnRequest(parentId, hostId);
  const forceFloatingExpanded = !!floatingRequest && isBlockingRequest(floatingRequest);
  const floatingMinimized = !forceFloatingExpanded && floatingState.minimized;
  const showFloatingTranscript = rightOpen && keepMainComposer && !floatingMinimized && (forceFloatingExpanded || floatingState.presentation === 'expanded');
  useLayoutEffect(() => {
    const wrapper = workspace.current?.querySelector<HTMLElement>(':scope > .yard-source-main > .yard-source-composer');
    if (!wrapper || !rightOpen || !keepMainComposer) { setFloatingSurface(undefined); return; }
    setFloatingSurface(wrapper.parentElement!);
    const form = wrapper.querySelector<HTMLElement>('[data-codex-composer-root]');
    if (form) form.inert = floatingMinimized;
    return () => { if (form) form.inert = false; };
  }, [workspace, rightOpen, keepMainComposer, floatingMinimized]);
  useEffect(() => {
    if (!closing) return;
    if (rightOpen) { setClosing(undefined); return; }
    const timer = setTimeout(() => setClosing(undefined), 240);
    return () => clearTimeout(timer);
  }, [closing, rightOpen]);
  useLayoutEffect(() => {
    const main = workspace.current?.querySelector<HTMLElement>(':scope > .yard-source-main');
    if (!main) return;
    const hideMain = rightOpen && !mainSelected && (expanded || narrow);
    const children = [...main.children].filter((node): node is HTMLElement => node instanceof HTMLElement);
    const hidden = children.filter(node => hideMain
      && !(preserveMainComposer && node.classList.contains('yard-source-composer'))
      && !(showFloatingTranscript && node.classList.contains('yard-source-transcript'))
      && !node.className.startsWith('yard-floating-chat-'));
    if (hidden.some(node => node.contains(document.activeElement))) {
      document.getElementById(tabId + '-button-' + tab?.id)?.focus({ preventScroll: true });
    }
    for (const node of children) {
      node.inert = hidden.includes(node);
      if (hidden.includes(node)) node.setAttribute('aria-hidden', 'true');
      else node.removeAttribute('aria-hidden');
    }
    if (expanded && rightOpen) {
      main.id = mainPanelId; main.setAttribute('role', 'tabpanel'); main.setAttribute('aria-labelledby', mainTabId);
    }
    return () => {
      for (const node of children) { node.inert = false; node.removeAttribute('aria-hidden'); }
      if (main.id === mainPanelId) { main.removeAttribute('id'); main.removeAttribute('role'); main.removeAttribute('aria-labelledby'); }
    };
  }, [workspace, rightOpen, expanded, narrow, mainSelected, preserveMainComposer, showFloatingTranscript, tab?.id, mainTabId, mainPanelId, tabId]);
  useLayoutEffect(() => {
    const pane = rightPane.current;
    const composer = workspace.current?.querySelector<HTMLElement>(':scope > .yard-source-main > .yard-source-composer');
    if (!pane || !composer || !rightOpen || !keepMainComposer) return;
    const measure = () => {
      const box = pane.getBoundingClientRect(), scale = box.width / pane.offsetWidth || 1;
      pane.style.setProperty('--right-panel-composer-overlay-reserve', (floatingMinimized ? 68 : composer.getBoundingClientRect().height / scale + 78) + 'px');
    };
    const observer = new ResizeObserver(measure); observer.observe(composer); observer.observe(pane); measure();
    return () => { observer.disconnect(); pane.style.removeProperty('--right-panel-composer-overlay-reserve'); };
  }, [workspace, rightOpen, keepMainComposer, floatingMinimized]);
  const imageTarget = rightOpen && !mainSelected && tab?.tool.kind === 'image-editor' ? tab.tool.target : undefined;
  useLayoutEffect(() => {
    const pane = rightPane.current, editor = imageTarget?.composer();
    if (!pane || !editor) return;
    const origin = editor.element()?.closest<HTMLElement>('.yard-source-main, .yard-source-sidechat');
    if (!origin) return;
    const measure = () => {
      const box = pane.getBoundingClientRect();
      const container = origin.getBoundingClientRect();
      const scale = pane.offsetWidth > 0 ? box.width / pane.offsetWidth : 1;
      const width = Math.min(560, Math.max(0, box.width / scale - 24));
      editor.placeImageEditor({ left: (box.left - container.left + (box.width - width * scale) / 2) / scale,
        bottom: (container.bottom - box.bottom) / scale + 16, width });
      const form = editor.element();
      if (form) pane.style.setProperty('--right-panel-composer-overlay-reserve', Math.max(118, form.getBoundingClientRect().height / scale + 16) + 'px');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(origin);
    if (editor.element()) observer.observe(editor.element()!);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect(); window.removeEventListener('resize', measure);
      editor.placeImageEditor();
      pane.style.removeProperty('--right-panel-composer-overlay-reserve');
    };
  }, [imageTarget]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !(mac ? event.metaKey : event.ctrlKey) || document.querySelector('dialog:modal')) return;
      const key = event.key.toLowerCase();
      const action = key === 'p' && !event.shiftKey && cwd ? 'open-file' :
        key === '`' && !event.shiftKey && cwd ? 'terminal' : key === 'g' && event.shiftKey && stream ? 'review' : null;
      if (!action) return;
      event.preventDefault();
      openLauncherAction(action);
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [mac, cwd, stream, turns, tabs]);
  useEffect(() => {
    if (!rightOpen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => { clearTimeout(timer); timer = undefined; setShowShortcuts(false); };
    const press = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(mac ? event.metaKey : event.ctrlKey)) return;
      if (event.key === (mac ? 'Meta' : 'Control') && !event.repeat && !timer) {
        timer = setTimeout(() => setShowShortcuts(true), 500);
      }
      if (!/^[1-9]$/.test(event.key)) return;
      const index = Number(event.key) - 1;
      const available = [...(expanded ? ['main'] : []), ...tabs.map(row => row.id)];
      const next = document.dir === 'rtl' ? available.at(-1 - index) : available[index];
      if (!next || document.querySelector('dialog:modal')) return;
      event.preventDefault();
      if (next === 'main') setActiveSurface('main');
      else { setSelected(next); setActiveSurface('tool'); }
      document.getElementById(next === 'main' ? mainTabId : tabId + '-button-' + next)?.focus({ preventScroll: true });
    };
    const up = (event: KeyboardEvent) => { if (event.key === (mac ? 'Meta' : 'Control')) release(); };
    window.addEventListener('keydown', press); window.addEventListener('keyup', up); window.addEventListener('blur', release);
    return () => {
      release();
      window.removeEventListener('keydown', press); window.removeEventListener('keyup', up); window.removeEventListener('blur', release);
    };
  }, [rightOpen, tabs, mac, expanded, mainTabId, tabId]);
  const summaryOpen = !rightOpen && (inline ? pinned : popoverOpen);
  const assets = useConversationAssets(turns, stream, { hostId, threadId: parentId, cwd,
    enabled: summaryOpen || rightOpen && tab?.tool.kind === 'sources' });
  const sources = { ...assets.sources, history: assets };
  useEffect(() => {
    if (!summaryOpen || inline) return;
    const outside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (!path.includes(summarySurface.current!) && !path.includes(summaryTrigger.current!)) setPopoverOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || summarySurface.current?.querySelector('[popover]:popover-open')) return;
      setPopoverOpen(false);
      summaryTrigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [inline, summaryOpen]);
  useEffect(() => {
    if (!supported || !summaryOpen || branch.loading || branch.error) return;
    const list = (params: Record<string, unknown>) => listSidechats(params, hostId);
    if (!branch.loaded) void sidechats.load(hostId, parentId, list);
    else if (branch.nextCursor) void sidechats.load(hostId, parentId, list, true);
  }, [supported, summaryOpen, hostId, parentId, branch.loaded, branch.loading, branch.error, branch.nextCursor]);

  const rows = mergeSidechats(sidechats, hostId, branch.children, [], branch.loaded, fallbackTitle);
  const labels = { new: 'New tab', 'draft-chat': 'Side chat', chat: 'Side chat', agent: 'Subagent', output: 'Output preview', terminal: 'Terminal', files: 'Files', browser: 'Browser', iab: 'Agent Browser',
    changes: 'Changes', sources: 'Sources', 'mcp-app': 'Tool app', goal: 'Goal', 'image-editor': 'Image editor', 'image-preview': 'Image preview' };
  const tabButton = (id: string) => tabId + '-button-' + id;
  const tabPanel = (id: string) => tabId + '-panel-' + id;
  function toolTitle(tool: Tool) {
    if (tool.kind === 'chat') return rows.find(row => row.conversationId === tool.view.stream.threadId)?.title ?? 'Side chat';
    if (tool.kind === 'agent') return subagents.has(tool.view.stream.threadId) ? subagentTitle(subagents.get(tool.view.stream.threadId)) : tool.title;
    if (tool.kind === 'output') return tool.file.name;
    if (tool.kind === 'files' && tool.file) return tool.file.name;
    if (tool.kind === 'terminal') return 'Terminal ' + tool.number;
    if (tool.kind === 'mcp-app') return tool.app.name;
    if (tool.kind === 'image-editor') return tool.target.title ?? 'Generated image';
    if (tool.kind === 'image-preview') return tool.image.label;
    return labels[tool.kind];
  }

  function showTab(tool: Tool = { kind: 'new' }, existing?: ToolTab, id = existing?.id ?? crypto.randomUUID()) {
    if (!existing) setTabs(current => [...current, { id, tool }]);
    setSelected(id);
    setActiveSurface('tool');
    setPopoverOpen(false);
    setTabVisible(true);
    return id;
  }

  function replaceTab(id: string, tool: Tool) {
    opening.current.delete(id);
    setTabs(current => current.map(row => row.id === id ? { id, tool } : row));
    setClosing(current => current?.tab.id === id ? { ...current, tab: { id, tool } } : current);
  }

  function openLauncherAction(action: string, replaceId?: string) {
    const id = replaceId ?? showTab();
    if (action === 'terminal' && cwd) replaceTab(id, { kind: 'terminal', number: ++terminalNumber.current,
      session: { sessionId: crypto.randomUUID(), hostId, cwd } });
    else if (action === 'side-chat') openDraftSidechat(id);
    else if (action === 'open-file' && cwd) replaceTab(id, { kind: 'files', cwd });
    else if (action === 'review' && stream) replaceTab(id, { kind: 'changes',
      turnId: stream.read().at(-1)?.id ?? turns?.at(-1)?.id ?? '', expanded: false });
    else if (action === 'agent-browser') replaceTab(id, { kind: 'iab' });
  }

  function openChild(id: string) {
    const existing = tabs.find(row => row.tool.kind === 'chat' && row.tool.view.stream.threadId === id);
    showTab({ kind: 'chat', view: { stream: new TurnStream(id, hostId) } }, existing);
  }

  function openSubagent(id: string, title: string) {
    const existing = tabs.find(row => row.tool.kind === 'agent' && row.tool.view.stream.threadId === id);
    showTab({ kind: 'agent', view: { stream: new TurnStream(id, hostId) }, title }, existing);
    setToolsExpanded(true);
  }

  function openGoal(threadId: string, goalHost: string) {
    showTab({ kind: 'goal', threadId, hostId: goalHost },
      tabs.find(row => row.tool.kind === 'goal' && row.tool.threadId === threadId && row.tool.hostId === goalHost));
  }

  function openImages(images: readonly EditableImage[], selectedId: string, target: ImageEditorTarget) {
    const historyImages = target.turns?.flatMap(turn => extractGeneratedImages(turn.items, turn.id, turn.startedAt ?? undefined)) ?? [];
    const available = [...new Map([...historyImages, ...images].map(image => [image.id, image])).values()];
    const existing = tabs.find(row => row.tool.kind === 'image-editor' && row.tool.target.stream === target.stream);
    const next: ImageEditorTool = { kind: 'image-editor', images: available, selectedId, target };
    if (existing) replaceTab(existing.id, next);
    showTab(next, existing);
    setToolsExpanded(true);
  }

  function openImagePreview(image: EditableImage, ownerHostId: string) {
    const existing = tabs.find(row => row.tool.kind === 'image-preview' && row.tool.hostId === ownerHostId && row.tool.image.id === image.id);
    if (existing) replaceTab(existing.id, { kind: 'image-preview', image, hostId: ownerHostId });
    showTab({ kind: 'image-preview', image, hostId: ownerHostId }, existing);
    setToolsExpanded(true);
  }

  async function closeTab(target = tab, restoreFocus = true) {
    if (!target || await fileLeaveGuards.current.get(target.id)?.() === false) return;
    opening.current.delete(target.id);
    const retained = (row: ToolTab) => row.id !== target.id &&
      !(row.tool.kind === 'image-editor' && row.tool.target.ownerTabId === target.id);
    setTabs(current => current.filter(retained));
    if (!tab || retained(tab)) return;
    const index = tabs.indexOf(tab), next = tabs.slice(index + 1).find(retained) ?? tabs.slice(0, index).filter(retained).at(-1);
    setSelected(next?.id);
    if (!next) {
      setClosing({ tab: target, expanded });
      setTabVisible(false);
      setToolsExpanded(false);
      setActiveSurface('tool');
    }
    if (!restoreFocus) return;
    if (next) document.getElementById(tabButton(next.id))?.focus();
    else if (target.tool.kind === 'mcp-app') {
      const { app } = target.tool;
      requestAnimationFrame(() => { if (!app.focusInline()) rightTrigger.current?.focus(); });
    } else rightTrigger.current?.focus();
  }

  async function createChild(id: string, queued?: QueuedSubmission) {
    if (opening.current.has(id)) return;
    const request = Symbol();
    replaceTab(id, { kind: 'new', working: true });
    opening.current.set(id, request);
    const current = () => alive.current && opening.current.get(id) === request;
    let stream: TurnStream | undefined;
    let removed = false;
    try {
      const thread = await forkSidechat(parentId, current, hostId);
      if (!current()) return;
      stream = new TurnStream(thread.id, hostId);
      if (queued) {
        const { thread: resumed } = await resumeThread(thread.id, hostId);
        if (resumed.id !== thread.id || !current()) return;
        const { deleted } = await deleteQueuedSubmission(parentId, queued.id, hostId);
        if (!deleted) throw new Error('This message is no longer queued.');
        removed = true;
        if (!current()) { await recoverQueuedDraft(hostId === 'local' ? thread.id : hostId + ':' + thread.id, queued); return; }
        stream.acknowledge((await submitTransferredInput(thread.id, queued, hostId)).turn);
      }
      if (current()) replaceTab(id, { kind: 'chat', view: { stream } });
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (stream && queued && removed) {
        const uncertain = error instanceof WorkspaceRequestError && error.uncertain;
        if (uncertain) message = 'Delivery to this side chat is unknown. Check the conversation before trying again.';
        else {
          await recoverQueuedDraft(hostId === 'local' ? stream.threadId : hostId + ':' + stream.threadId, queued);
          message = 'The message is back in the side chat draft. ' + message;
        }
        if (current()) replaceTab(id, { kind: 'chat', view: { stream }, error: message });
      } else if (current()) replaceTab(id, { kind: 'new', error: message });
    }
  }

  function openOutput(file: OutputFile, reveal?: number) {
    const existing = tabs.find(row => row.tool.kind === 'output' && row.tool.file.path === file.path);
    const tool = { kind: 'output', file, reveal } as const;
    if (existing) replaceTab(existing.id, tool);
    showTab(tool, existing);
  }
  function revealOutput(file: OutputFile) { openOutput(file, performance.now()); }

  function openSourceFile(file: PromptAttachment) { openOutput(attachmentOutput(file)); }

  function openSources() {
    showTab({ kind: 'sources' }, tabs.find(row => row.tool.kind === 'sources'));
    setToolsExpanded(true);
  }

  function openDraftSidechat(replaceId?: string) {
    const existing = tabs.find(row => row.tool.kind === 'draft-chat') ?? (closing?.tab.tool.kind === 'draft-chat' ? closing.tab : undefined);
    if (existing) {
      setTabs(current => {
        const retained = current.filter(row => !replaceId || replaceId === existing.id || row.id !== replaceId);
        return retained.some(row => row.id === existing.id) ? retained : [...retained, existing];
      });
      if (closing?.tab.id === existing.id) setClosing(undefined);
      showTab(existing.tool, existing);
    } else if (replaceId) replaceTab(replaceId, { kind: 'draft-chat' });
    else showTab({ kind: 'draft-chat' });
  }

  useImperativeHandle(ref, () => ({
    createSidechat() { openDraftSidechat(); },
    openQueuedSidechat(item) { return createChild(showTab(), item); },
    openOutput,
    revealOutput,
    openPage,
    openSubagent,
    openGoal,
    openImages,
    openMcpApp(app) {
      const existing = tabs.find(row => row.id === app.id);
      showTab({ kind: 'mcp-app', app }, existing, app.id);
      setToolsExpanded(true);
      requestAnimationFrame(() => document.getElementById(tabButton(app.id))?.focus({ preventScroll: true }));
    },
    closeMcpApp(id) {
      const existing = tabs.find(row => row.id === id && row.tool.kind === 'mcp-app');
      if (existing) closeTab(existing, false);
    },
    openChanges(turnId) {
      const existing = tabs.find(row => row.tool.kind === 'changes');
      const tool = { kind: 'changes', turnId, expanded: existing?.tool.kind === 'changes' ? existing.tool.expanded : true } as const;
      if (existing?.tool.kind === 'changes' && existing.tool.turnId !== turnId) replaceTab(existing.id, tool);
      showTab(tool, existing);
    },
  }));

  function openPage(url: string) {
    openClientBrowser({ type: 'open-in-browser', url, conversationId: parentId, hostId }, message => {
      if (typeof message.url === 'string') {
        openBrowser(undefined, message.url);
        setToolsExpanded(false);
      }
    });
  }

  function openBrowser(id: string | undefined, value: string, current?: WorkspaceBrowserView) {
    const url = parseBrowserAddress(value);
    const bridge = (window as ChromeWindow).workbenchChrome;
    if (!url || !bridge) return null;
    const target = current?.target ?? { conversationId: hostId === 'local' ? parentId : hostId + ':' + parentId, browserTabId: id ?? crypto.randomUUID() };
    if (!current) bridge.enableEmbeddedPages();
    bridge.setConversationHost(target.conversationId, hostId);
    bridge.commandEmbeddedPage(target, { type: 'navigate', url: url.href });
    if (!current) {
      const tool: Tool = { kind: 'browser', view: { bridge, target } };
      if (id !== undefined) replaceTab(id, tool);
      else showTab(tool, undefined, target.browserTabId);
    }
    return target.browserTabId;
  }
  return <ScopedComposerContext scope={conversationScope(parentId, hostId)} hostId={hostId} threadId={parentId}
    insertReference={insertReference} appendPrompt={appendPrompt}>
  <WorkspaceOutputLinks value={{ cwd: cwd ?? '', hostId, threadId: parentId, open: openOutput, openPage, appendPrompt }}>
    <div className="yard-source-right-controls">
      <button type="button" title="Summary" aria-label="Summary" ref={summaryTrigger} aria-controls={summaryId} aria-expanded={summaryOpen}
        onClick={() => {
          if (rightOpen) {
            setTabVisible(false);
            if (inline) setPinned(true); else setPopoverOpen(true);
          } else if (inline) setPinned(value => !value);
          else setPopoverOpen(value => !value);
        }}><WorkspaceIcon name="summary" /></button>
      <button type="button" ref={rightTrigger} title={rightOpen ? 'Close right sidebar' : 'Open right sidebar'}
        aria-label={rightOpen ? 'Close right sidebar' : 'Open right sidebar'} aria-controls={tabId} aria-expanded={rightOpen}
        onClick={() => {
          if (!rightOpen && !activeTab) showTab({ kind: 'new', placeholder: true });
          else { setPopoverOpen(false); setTabVisible(!rightOpen); }
        }}><WorkspaceIcon name={rightOpen ? 'sidebar' : 'sidebarClosed'} className="rotate-180" /></button>
    </div>
    {summaryOpen && <aside className="yard-source-summary rounded-2xl bg-surface-elevated-secondary electron:elevation-prominent" id={summaryId} ref={summarySurface}
      aria-label="Conversation summary" data-summary-inline={inline} data-summary-panel-variant="summary" data-summary-panel-density="default">
      <div data-plan-navigation-scope={JSON.stringify([hostId, parentId])} />
      <Outputs create={createOutput} choose={openOutput} reveal={revealOutput} hostId={hostId} assets={assets} />
      {subagents.size > 0 && <SummarySection key={`${hostId}:${parentId}:subagents`} sectionKey="subagents"
        title="Subagents" itemCount={subagents.size} className="yard-source-subagent-list">
        {[...subagents].map(([id, child]) => <AgentLink key={id} id={id} name={subagentTitle(child)}
          status={child.status.type === 'active' ? 'running' : undefined} open={openSubagent} />)}
      </SummarySection>}
      <SummarySection key={`${hostId}:${parentId}:side-chats`} sectionKey="side-chats"
        title="Side chats" itemCount={rows.length} className="yard-source-sidechat-list"
        actions={<button type="button" className="yard-source-output-add hover:bg-primary-ghost-hover" aria-label="New side chat"
          title={supported ? 'New side chat' : 'Side chats require Codex CLI 0.169.1 or later'} disabled={!supported}
          onClick={() => openDraftSidechat()}><WorkspaceIcon name="plus" /></button>}>
        {rows.map(row => <button type="button" key={row.conversationId}
          data-attached-thread-id={row.conversationId} onClick={() => openChild(row.conversationId)}>
          <MessageSquare size={14} aria-hidden="true" /><span dir="auto">{row.title}</span>
          {row.isResponseInProgress && <span className="yard-source-sidechat-activity" aria-label="In progress" />}
        </button>)}
      </SummarySection>
      <SourcesSummary key={`${hostId}:${parentId}:sources`} data={sources} openDetails={openSources} openFile={openSourceFile} attach={attachSource} cwd={cwd} insertPlugin={insertPlugin} hostId={hostId} />
      {branch.error && <p role="alert">{branch.error}</p>}
    </aside>}
    <aside ref={rightPane} className="yard-source-sidechat" id={tabId} data-panel-open={rightOpen} data-expanded={expanded}
      data-active-surface={mainSelected ? 'main' : 'tool'} data-main-composer={keepMainComposer}
      data-tool-kind={tab?.tool.kind} inert={!rightOpen} aria-hidden={!rightOpen}
      aria-label={tab ? labels[tab.tool.kind] : 'Right sidebar'}>
      {tab && <>
      {rightOpen && !expanded && <WorkspaceSplitter workspace={workspace} pane={tabId} ratio={paneRatio} />}
      <div className="yard-source-sidechat-tabbar">
        <div className="yard-source-tool-tabs" role="tablist" aria-label="Chat tabs" hidden={!expanded && tab.tool.kind === 'new' && tab.tool.placeholder}
          onKeyDown={event => {
            if ((event.target as HTMLElement).getAttribute('role') !== 'tab') return;
            const available = [...(expanded ? ['main'] : []), ...tabs.map(row => row.id)];
            const index = available.indexOf(mainSelected ? 'main' : tab.id), last = available.length - 1;
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? last :
              event.key === 'ArrowRight' ? (index + 1) % available.length : event.key === 'ArrowLeft' ? (index + last) % available.length : -1;
            const next = available[target];
            if (!next) return;
            event.preventDefault();
            if (next === 'main') setActiveSurface('main');
            else { setSelected(next); setActiveSurface('tool'); }
            document.getElementById(next === 'main' ? mainTabId : tabButton(next))?.focus();
          }}>
          {expanded && <div className="yard-source-labeled-tab yard-source-main-tab" data-active={mainSelected}>
            <button type="button" role="tab" id={mainTabId} aria-selected={mainSelected} tabIndex={mainSelected ? 0 : -1}
              aria-controls={mainPanelId} aria-label={mainLabel} title={mainLabel} onClick={() => setActiveSurface('main')}>
              <WorkspaceIcon name="tabChat" /><span className="yard-source-tool-tab-title">{mainLabel}</span>
              {showShortcuts && <kbd aria-hidden="true">{mac ? '⌘' : 'Ctrl+'}{document.dir === 'rtl' ? tabs.length + 1 : 1}</kbd>}
            </button>
          </div>}
          {renderTabs.map((row, index) => {
            const { id, tool } = row;
            const isActive = id === tab.id && !mainSelected;
            const shortcutIndex = index + (expanded ? 1 : 0);
            const button = <button type="button" role="tab" key={id} id={tabButton(id)} aria-selected={isActive}
            tabIndex={isActive ? 0 : -1} aria-controls={tabPanel(id)} aria-label={toolTitle(tool)}
            title={tool.kind === 'browser' ? undefined : toolTitle(tool)} onClick={() => { setSelected(id); setActiveSurface('tool'); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeTab(row); } }}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}>
            {tool.kind === 'agent' ? <Bot className="yard-source-subagent-icon" size={14} aria-hidden="true" /> :
              tool.kind === 'terminal' ? <WorkspaceIcon name="tabTerminal" /> : tool.kind === 'browser' || tool.kind === 'iab' || tool.kind === 'new' ? <WorkspaceIcon name="tabBrowser" /> :
              tool.kind === 'chat' || tool.kind === 'draft-chat' ? <WorkspaceIcon name="tabChat" /> : tool.kind === 'output' ? <FileTypeIcon name={tool.file.name} size={14} /> :
              tool.kind === 'files' ? tool.file ? <FileTypeIcon name={tool.file.name} size={14} /> : <WorkspaceIcon name="tabFiles" /> :
              tool.kind === 'changes' ? <Diff size={14} aria-hidden="true" /> : tool.kind === 'sources' ? <Workflow size={13} aria-hidden="true" /> :
              tool.kind === 'mcp-app' ? <AtSign size={14} aria-hidden="true" /> : tool.kind === 'goal' ? <GoalIcon name="goal" size={16} /> :
              tool.kind === 'image-editor' || tool.kind === 'image-preview' ? <WorkspaceIcon name="toolImage" /> : null}
            <span className="yard-source-tool-tab-title">{tool.kind === 'browser' ? <BrowserTabTitle view={tool.view} /> : toolTitle(tool)}</span>
            {showShortcuts && shortcutIndex < 9 && <kbd aria-hidden="true">{mac ? '⌘' : 'Ctrl+'}{document.dir === 'rtl' ? tabs.length - index : shortcutIndex + 1}</kbd>}
            </button>;
            const closeLabel = 'Close ' + toolTitle(tool) + ' tab';
            return <div className="yard-source-labeled-tab" key={id} data-active={isActive}>
              {button}
              <button type="button" title={closeLabel} aria-label={closeLabel} data-app-shell-tab-close-button="" tabIndex={-1}
                onMouseDown={event => event.preventDefault()} onClick={() => closeTab(row)}>
                <WorkspaceIcon name="close" size={14} />
              </button>
            </div>;
          })}
        </div>
        <button type="button" aria-label="New tab" title="New tab" onClick={() => {
          if (tab.tool.kind === 'new' && tab.tool.placeholder && !tab.tool.working) replaceTab(tab.id, { ...tab.tool, placeholder: false });
          else showTab();
        }}><WorkspaceIcon name="plus" /></button>
        <button type="button" className="yard-source-tool-expand" aria-pressed={expanded} aria-label={expanded ? 'Exit full screen' : 'Enter full screen'}
          title={expanded ? 'Exit full screen' : 'Enter full screen'} onClick={() => {
            setActiveSurface('tool');
            if (tab.tool.kind === 'changes') replaceTab(tab.id, { ...tab.tool, expanded: !expanded });
            else setToolsExpanded(value => !value);
          }}>
          <WorkspaceIcon name={expanded ? 'panelCollapse' : 'panelExpand'} />
          {expanded && <span>Exit full view</span>}
        </button>
      </div>
      {renderTabs.map(({ id, tool }) => {
        const panel = { panelId: tabPanel(id), labelId: tabButton(id) };
        const visible = id === tab.id && !mainSelected;
        const ownsImageComposer = imageTarget?.ownerTabId === id;
        if (tool.kind === 'terminal') return <TerminalPanel key={id} session={tool.session} visible={visible} tab={panel} />;
        const newTools = (tool.kind === 'new' || tool.kind === 'browser') && <NewTab menu={newTabMenu} actions={[
              ...(cwd ? [{ id: 'open-file', title: 'Files', keyboardShortcut: mac ? '⌘P' : 'Ctrl+P', icon: <Folders size={16} aria-hidden="true" /> },
                { id: 'terminal', title: 'Terminal', keyboardShortcut: mac ? '⌘`' : 'Ctrl+`', icon: <SquareTerminal size={16} aria-hidden="true" /> }] : []),
              ...(stream ? [{ id: 'review', title: 'Changes', keyboardShortcut: mac ? '⌘⇧G' : 'Ctrl+Shift+G', icon: <Diff size={16} aria-hidden="true" /> }] : []),
              ...(supported ? [{ id: 'side-chat', title: 'Side chat', icon: <MessageSquarePlus size={16} aria-hidden="true" /> }] : []),
              ...(hostId === 'local' ? [{ id: 'agent-browser', title: 'Agent Browser', icon: <WorkspaceIcon name="tabBrowser" /> }] : []),
            ]}
            yardResolveUrl={newTabAddress} yardOpenUrl={value => openBrowser(id, value, tool.kind === 'browser' ? tool.view : undefined)}
            onSearchFiles={cwd ? query => replaceTab(id, { kind: 'files', cwd, query }) : undefined}
            onActionSelect={action => openLauncherAction(action.id, id)} onToggleBottomPanel={openBottomTerminal}>
              {tool.kind === 'new' && tool.working && <p role="status">Opening side chat…</p>}
              {tool.kind === 'new' && tool.error && <p role="alert">{tool.error}</p>}
            </NewTab>;
        return <div className="yard-source-tool-panel" key={id} role="tabpanel" id={panel.panelId} aria-labelledby={panel.labelId}
          hidden={!visible && !ownsImageComposer} inert={!visible && !ownsImageComposer} data-image-composer-owner={ownsImageComposer ? '' : undefined}>
          {tool.kind === 'iab' ? visible && <IabBrowserPanel sessionId={parentId} request={requestIabBrowser} /> :
            tool.kind === 'mcp-app' ? <McpAppTabContent app={tool.app} /> :
            tool.kind === 'output' ? <WorkspaceFiles root={cwd && tool.file.path.startsWith(cwd.replace(/\/$/, '') + '/') ? cwd : tool.file.path.slice(0, tool.file.path.lastIndexOf('/')) || '/'}
              file={tool.file} hostId={hostId} onSelectFile={file => replaceTab(id, { kind: 'output', file })}
              registerLeave={guard => registerFileLeave(id, guard)}
              reveal={tool.reveal} openLinkedFile={openOutput} openPage={openPage} appendPrompt={appendPrompt} /> : tool.kind === 'draft-chat' ?
            <DraftSidechat source={parentStream} promote={view => replaceTab(id, { kind: 'chat', view })} /> : tool.kind === 'chat' ?
            <Sidechat view={tool.view} transferError={tool.error} openOutput={openOutput} openSubagent={openSubagent} openPage={openPage} openGoal={openGoal}
              openImages={openImages} tabId={id} /> :
            tool.kind === 'agent' ? <Sidechat view={tool.view} openOutput={openOutput} openSubagent={openSubagent} openPage={openPage} openGoal={openGoal}
              openImages={openImages} tabId={id} /> :
            tool.kind === 'files' ? <WorkspaceFiles root={tool.cwd} initialQuery={tool.query} hostId={hostId} file={tool.file}
              registerLeave={guard => registerFileLeave(id, guard)}
              onSelectFile={file => replaceTab(id, { ...tool, file })} /> : tool.kind === 'browser' ?
            <BrowserTab view={tool.view}>{newTools}</BrowserTab> : tool.kind === 'sources' ?
            <SourcesPanel data={sources} openFile={openSourceFile} openPage={url => openBrowser(undefined, url)} /> : tool.kind === 'changes' && stream ?
            <TurnChangesPanel key={tool.turnId} turnId={tool.turnId} stream={stream} turns={turns} cwd={cwd} /> :
            tool.kind === 'goal' ? <GoalTab threadId={tool.threadId} hostId={tool.hostId} /> :
            tool.kind === 'image-editor' ? <ImageEditorTab tool={tool} visible={visible} select={selectedId => replaceTab(id, { ...tool, selectedId })} openImage={openImagePreview} /> :
            tool.kind === 'image-preview' ? <Suspense fallback={null}><GeneratedImageEditor readOnly images={[tool.image]} selectedId={tool.image.id}
              hostId={tool.hostId} visible={visible} onOpenImage={image => openImagePreview(image, tool.hostId)} /></Suspense> : newTools}
        </div>;
      })}
      </>}
    </aside>
    {floatingSurface && <FloatingChat surface={floatingSurface} scope={floatingScope} title={mainLabel} state={floatingState} change={setFloatingState}
      forceExpanded={forceFloatingExpanded} openMain={() => setActiveSurface('main')} />}
  </WorkspaceOutputLinks>
  </ScopedComposerContext>;
}
