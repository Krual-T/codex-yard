/** @jsxRuntime classic */
/** @jsx React.createElement */
/** @jsxFrag React.Fragment */
import type * as ReactRuntime from 'react';

interface TabAction {
  id: string;
  title: string;
  icon: ReactRuntime.ReactNode;
  keyboardShortcut?: string;
  showInNewTabTools?: boolean;
  deferSelectionUntilDropdownClose?: boolean;
}
interface NewTabProps {
  actions: TabAction[];
  children?: ReactRuntime.ReactNode;
  onActionSelect(action: TabAction): void;
  onToggleBottomPanel(): void;
  yardResolveUrl?(value: string): string | null;
  yardOpenUrl?(url: string): unknown;
  onSearchFiles?(query: string): void;
}
export interface NewTabMenu {
  Dropdown: ReactRuntime.ComponentType<{ align: 'end'; className?: string; triggerButton: ReactRuntime.ReactElement; children: ReactRuntime.ReactNode; onCloseAutoFocus(event: { preventDefault(): void }): void }>;
  Item: ReactRuntime.ComponentType<{ onSelect(event: { preventDefault(): void }): void; children: ReactRuntime.ReactNode; className?: string; disabled?: boolean; 'aria-label'?: string }>;
}

const defaultPins = ['terminal', 'side-chat', 'open-file'];
const pinsKey = 'yard:new-tab-pinned-actions';
const pinsEvent = 'yard-new-tab-pins-changed';
function readPins() {
  try { return localStorage.getItem(pinsKey); } catch { return null; }
}
function subscribePins(listener: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === pinsKey || event.key === null) listener(); };
  window.addEventListener(pinsEvent, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(pinsEvent, listener); window.removeEventListener('storage', storage); };
}

// Layout metrics follow New tab's L/X/ee components in App 26.1111.21308.
// Keep the pinned renderer's theme tokens and React dispatcher.
const css = `
.yard-new-tab { --yard-new-tab-card-background:rgb(243 243 243); container-type:size; padding:0 24px 32px; background:var(--color-surface); }
.dark .yard-new-tab,:root[data-theme="dark"] .yard-new-tab { --yard-new-tab-card-background:var(--alpha-04); }
.yard-new-tab-content { width:100%; max-width:576px; margin:0 auto; padding-top:max(25cqh,32px); display:flex; flex-direction:column; gap:32px; }
.yard-new-tab-search { display:flex; align-items:center; gap:10px; width:100%; min-height:50px; padding:0 18px; border:1px solid var(--color-border); border-radius:999px; box-shadow:0 4px 20px #00000006; }
.yard-new-tab-search:focus-within { outline:2px solid var(--color-text-tertiary); outline-offset:2px; }
.yard-new-tab-search svg { flex:none; width:16px; height:16px; }
.yard-new-tab-search input { width:100%; min-width:0; padding:12px 0; border:0; outline:0; background:transparent; color:inherit; font:inherit; font-size:14px; }
.yard-new-tab-search input::placeholder { color:var(--color-text-tertiary); opacity:1; }
.yard-new-tab-tools { display:flex; flex-direction:column; gap:16px; }
.yard-new-tab-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.yard-new-tab-heading h3 { margin:0; font-size:14px; font-weight:500; }
.yard-new-tab-cards { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; }
.yard-new-tab-card { display:flex; flex-direction:column; align-items:flex-start; justify-content:center; gap:12px; min-width:0; min-height:88px; border:0; border-radius:16px; padding:16px 24px; background:var(--yard-new-tab-card-background); text-align:start; cursor:pointer; font:inherit; transition:background-color var(--yard-motion-fast,100ms) ease-out,transform var(--yard-motion-fast,100ms) var(--yard-motion-ease,ease-out); }
.yard-new-tab-card:hover { background:var(--alpha-08); }
.yard-new-tab-card:active { transform:translateY(1px); }
.yard-new-tab-card svg { width:16px; height:16px; }
.yard-new-tab-card span { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:14px; }
.yard-new-tab-card:focus-visible,.yard-new-tab-more:focus-visible { outline:2px solid currentColor; outline-offset:3px; }
.yard-new-tab-more { display:flex; align-items:center; justify-content:center; width:28px; height:28px; border-radius:6px; cursor:pointer; transition:background-color var(--yard-motion-fast,100ms) ease-out; }
.yard-new-tab-more:hover { background:var(--alpha-04); }
.yard-new-tab-more[aria-expanded="true"] { background:var(--alpha-04); }
.yard-new-tab-menu[role="menu"] { width:288px; max-width:calc(100vw - 16px); max-height:calc(100dvh - 16px); overflow-y:auto; padding:4px; border-radius:16px; font-size:14px; }
.yard-new-tab-menu-row { display:flex; align-items:center; border-radius:12px; }
.yard-new-tab-menu-row[data-pinned="true"] { background:var(--alpha-04); }
.yard-new-tab-menu-row + .yard-new-tab-menu-row { margin-top:2px; }
.yard-new-tab-menu [role="menuitem"] { display:flex; align-items:center; gap:8px; min-width:0; min-height:28px; padding:3px 8px; border-radius:12px; cursor:pointer; outline:none; }
.yard-new-tab-menu [role="menuitem"]:not([disabled],[data-disabled]):is(:hover,:focus-visible,[data-highlighted]) { background:var(--alpha-08); }
.yard-new-tab-menu-action { flex:1; text-align:start; }
.yard-new-tab-menu svg { width:16px; height:16px; flex:none; }
.yard-new-tab-menu-title { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.yard-new-tab-menu kbd { flex:none; border-radius:999px; padding:0 6px; background:var(--alpha-08); color:var(--color-text-secondary); font:inherit; font-size:12px; line-height:18px; }
.yard-new-tab-menu .yard-new-tab-pin { flex:none; width:30px; justify-content:center; padding-inline:6px; color:var(--color-text-tertiary); }
.yard-new-tab-pin [data-pinned="true"] svg { fill:currentColor; }
.yard-new-tab-menu [role="separator"] { margin:4px 8px; border-top:1px solid var(--color-border); }
.yard-new-tab-menu > [role="menuitem"] { width:100%; }
.yard-new-tab-menu [disabled],.yard-new-tab-menu [data-disabled] { color:var(--color-text-tertiary); cursor:default; opacity:.65; }
.yard-new-tab-customize { position:fixed; inset:0; width:min(400px,calc(100vw - 32px)); max-height:calc(100dvh - 32px); margin:auto; padding:20px; overflow:auto; border:1px solid var(--color-border); border-radius:20px; background:var(--color-surface); color:var(--color-text-primary); box-shadow:var(--shadow-dropdown-overlay); font:14px/1.5 var(--font-ui-family,var(--font-sans-default)); }
.yard-new-tab-customize::backdrop { background:#0005; }
.yard-new-tab-customize h3 { margin:0 0 8px; font-size:16px; font-weight:500; }
.yard-new-tab-customize p { margin:0 0 12px; color:var(--color-text-secondary); }
.yard-new-tab-customize-row { display:flex; align-items:center; gap:8px; min-height:40px; }
.yard-new-tab-customize-row label { display:flex; flex:1; align-items:center; gap:8px; min-width:0; cursor:pointer; }
.yard-new-tab-customize-row input[type="checkbox"] { appearance:auto; flex:none; width:14px; height:14px; margin:0; accent-color:var(--color-text-primary); cursor:pointer; }
.yard-new-tab-customize-row label span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.yard-new-tab-customize-row svg { flex:none; width:16px; height:16px; }
.yard-new-tab-customize button { min-width:28px; min-height:28px; border-radius:8px; cursor:pointer; }
.yard-new-tab-customize button:hover { background:var(--alpha-08); }
.yard-new-tab-customize button:disabled { opacity:.35; cursor:default; }
.yard-new-tab-customize footer { display:flex; justify-content:space-between; margin-top:16px; gap:12px; }
.yard-new-tab-customize footer button { padding:4px 12px; background:var(--alpha-04); }
@container (max-width:440px) { .yard-new-tab-card { padding-inline:16px; } }
@container (max-width:320px) { .yard-new-tab-cards { grid-template-columns:repeat(2,minmax(0,1fr)); } }
`;

type NewTabViewProps = NewTabProps & { recentContent?: ReactRuntime.ReactNode; menu: NewTabMenu };

function NewTabView({ runtime: React, actions, children, onActionSelect, onToggleBottomPanel, yardResolveUrl, yardOpenUrl, onSearchFiles, recentContent, menu }:
  NewTabViewProps & { runtime: typeof ReactRuntime }) {
  const [query, setQuery] = React.useState('');
  const [error, setError] = React.useState('');
  const pendingAction = React.useRef<TabAction | null>(null);
  const pendingCustomize = React.useRef(false);
  const root = React.useRef<HTMLDivElement>(null);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [customizing, setCustomizing] = React.useState(false);
  const savedPins = React.useSyncExternalStore(subscribePins, readPins);
  const pins = React.useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(savedPins ?? 'null');
      if (Array.isArray(parsed) && parsed.every(id => typeof id === 'string')) return [...new Set(parsed)] as string[];
    } catch {}
    return defaultPins;
  }, [savedPins]);
  const customized = JSON.stringify(pins) !== JSON.stringify(defaultPins);
  React.useEffect(() => { if (customizing) dialog.current?.showModal(); }, [customizing]);
  const { Dropdown, Item } = menu;
  const available = actions.filter(action => action.showInNewTabTools !== false);
  const cards = pins.flatMap(id => available.filter(action => action.id === id));
  const ordered = [...cards, ...available.filter(action => !pins.includes(action.id))];
  function savePins(next: string[] | null) {
    try {
      if (next) localStorage.setItem(pinsKey, JSON.stringify(next));
      else localStorage.removeItem(pinsKey);
      window.dispatchEvent(new Event(pinsEvent));
    } catch { setError('无法保存工具布局，请检查浏览器存储设置。'); }
  }
  function togglePin(id: string) { savePins(pins.includes(id) ? pins.filter(value => value !== id) : [...pins, id]); }
  function movePin(id: string, delta: number) {
    const next = [...pins], index = next.indexOf(id), other = next.indexOf(cards[cards.findIndex(action => action.id === id) + delta]!.id);
    [next[index], next[other]] = [next[other]!, next[index]!];
    savePins(next);
  }
  function pinIcon() {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m16 3 5 5-4 2-3 5-2 1-4-4 1-2 5-3Z" /><path d="m8 16-5 5" /></svg>;
  }
  function customizeIcon() {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 6h7m4 0h7M3 18h3m4 0h11" /><circle cx="12" cy="6" r="2" /><circle cx="8" cy="18" r="2" /></svg>;
  }
  const hasFiles = available.some(action => action.id === 'open-file');
  const searchLabel = hasFiles ? yardResolveUrl ? '搜索文件或输入网址' : '搜索文件' : '输入网址';
  return <div ref={root} data-new-tab-scroll-root className="yard-new-tab flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto bg-surface-canvas select-none">
    <style>{css}</style>
    <div className="yard-new-tab-content">
      {(yardResolveUrl || onSearchFiles) && <form className="yard-new-tab-search text-secondary" role="search" onSubmit={event => {
        event.preventDefault();
        const value = query.trim();
        if (!value) return;
        setError('');
        const url = yardResolveUrl?.(value);
        if (url) {
          if (yardOpenUrl?.(url) == null) setError('暂时无法打开网页，请稍后重试。');
        }
        else if (hasFiles) {
          if (onSearchFiles) onSearchFiles(value);
          else window.postMessage({ type: 'file-search-command-menu', query: value }, location.origin);
        }
      }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 4.5 4.5" /></svg>
        <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" spellCheck={false} />
      </form>}
      {error ? <p role="alert" className="text-secondary">{error}</p> : null}
      <section className="yard-new-tab-tools" aria-label="新建">
        <div className="yard-new-tab-heading text-secondary">
          <h3>新建</h3>
          {available.length ? <Dropdown align="end" className="yard-new-tab-menu" triggerButton={<button type="button" className="yard-new-tab-more" aria-label="更多工具" title="更多工具"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></svg></button>} onCloseAutoFocus={event => {
            if (pendingCustomize.current) { pendingCustomize.current = false; event.preventDefault(); setCustomizing(true); }
            const action = pendingAction.current;
            if (action) { pendingAction.current = null; event.preventDefault(); onActionSelect(action); }
          }}>
            {available.map(action => <div key={action.id} className="yard-new-tab-menu-row" data-pinned={pins.includes(action.id)}>
              <Item className="yard-new-tab-menu-action" onSelect={() => { pendingAction.current = action; }}>
                {action.icon}<span className="yard-new-tab-menu-title">{action.title}</span>{action.keyboardShortcut && <kbd>{action.keyboardShortcut}</kbd>}
              </Item>
              <Item className="yard-new-tab-pin" aria-label={(pins.includes(action.id) ? '取消固定 ' : '固定 ') + action.title} onSelect={event => { event.preventDefault(); togglePin(action.id); }}>
                <span data-pinned={pins.includes(action.id)}>{pinIcon()}</span>
              </Item>
            </div>)}
            <div role="separator" />
            <Item onSelect={() => { pendingCustomize.current = true; }}>{customizeIcon()}Customize</Item>
            <Item disabled={!customized} onSelect={() => savePins(null)}>Reset to default</Item>
            {available.some(action => action.id === 'terminal') ? <><div role="separator" /><Item onSelect={onToggleBottomPanel}>在底部面板打开终端</Item></> : null}
          </Dropdown> : null}
        </div>
        <div className="yard-new-tab-cards">
          {cards.map(action => <button key={action.id} type="button" className="yard-new-tab-card text-default" onClick={() => onActionSelect(action)} title={action.title}>
            {action.icon}<span>{action.title}</span>
          </button>)}
        </div>
      </section>
      {children}
      {recentContent}
    </div>
    {customizing && <dialog ref={dialog} className="yard-new-tab-customize" aria-label="Customize tools" onClose={() => {
      setCustomizing(false); root.current?.querySelector<HTMLButtonElement>('.yard-new-tab-more')?.focus({ preventScroll: true });
    }}>
      <h3>Customize</h3><p>选择新标签页显示的工具，并调整顺序。</p>
      {ordered.map(action => {
        const index = cards.indexOf(action), pinned = index >= 0;
        return <div className="yard-new-tab-customize-row" key={action.id}>
          <label><input type="checkbox" checked={pinned} onChange={() => togglePin(action.id)} />{action.icon}<span>{action.title}</span></label>
          {pinned && <><button type="button" disabled={index === 0} aria-label={'上移 ' + action.title} onClick={() => movePin(action.id, -1)}>↑</button>
            <button type="button" disabled={index === cards.length - 1} aria-label={'下移 ' + action.title} onClick={() => movePin(action.id, 1)}>↓</button></>}
        </div>;
      })}
      <footer><button type="button" disabled={!customized} onClick={() => savePins(null)}>Reset to default</button><button type="button" onClick={() => dialog.current?.close()}>Done</button></footer>
    </dialog>}
  </div>;
}

export function createNewTab(React: typeof ReactRuntime) {
  return function NewTab(props: NewTabViewProps) {
    return <NewTabView {...props} runtime={React} />;
  };
}

export function installNewTab(React: typeof ReactRuntime): void {
  const NewTab = createNewTab(React);
  const surface = window as Window & {
    workbenchNewTab?: (props: NewTabProps, recentContent: ReactRuntime.ReactNode, menu: NewTabMenu) => ReactRuntime.ReactNode;
    workbenchNewTabIcon?: () => ReactRuntime.ReactNode;
  };
  surface.workbenchNewTab = (props, recentContent, menu) => <NewTab {...props} recentContent={recentContent} menu={menu} />;
  surface.workbenchNewTabIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></svg>;
}
