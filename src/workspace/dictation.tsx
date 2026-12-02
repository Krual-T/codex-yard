import { Mic, Square, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DictationSession, dictationSupport, type DictationEnvironment } from './dictation-session.ts';
import './dictation.css';

export { appendDictatedText } from './dictation-session.ts';

/** Starts only from a user click. onText receives final segments; scope identifies
 * the owning conversation/question and cancels recognition when it changes. */
export function DictationButton({ onText, onStart, disabled = false, scope, className, size = 16 }: {
  onText(text: string): void;
  onStart?(): void;
  disabled?: boolean;
  scope?: string;
  className?: string;
  size?: number;
}) {
  const [session] = useState(() => new DictationSession());
  const state = useSyncExternalStore(session.subscribe, session.read);
  const button = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onText, onStart });
  const id = useId();
  useLayoutEffect(() => { callbacks.current = { onText, onStart }; });
  useLayoutEffect(() => {
    if (disabled) session.cancel();
    return () => session.cancel();
  }, [session, scope, disabled]);
  useEffect(() => {
    const cancel = () => session.cancel();
    const visibility = () => { if (document.hidden) cancel(); };
    window.addEventListener('pagehide', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('pagehide', cancel); document.removeEventListener('visibilitychange', visibility); };
  }, [session]);
  useLayoutEffect(() => {
    const surface = popup.current;
    if (!surface || !state.message) { surface?.hidePopover(); return; }
    function position() {
      const bounds = button.current?.getBoundingClientRect();
      if (!surface || !bounds) return;
      Object.assign(surface.style, { width: Math.min(340, innerWidth - 16) + 'px',
        left: Math.max(8, Math.min(innerWidth - Math.min(340, innerWidth - 16) - 8, bounds.right - 340)) + 'px' });
      const above = bounds.top - surface.offsetHeight - 6;
      surface.style.top = Math.max(8, Math.min(innerHeight - surface.offsetHeight - 8, above >= 8 ? above : bounds.bottom + 6)) + 'px';
    }
    if (!surface.matches(':popover-open')) surface.showPopover();
    position();
    const outside = (event: PointerEvent) => {
      if (session.read().phase !== 'idle' || !(event.target instanceof Node)) return;
      if (!surface.contains(event.target) && !button.current?.contains(event.target)) session.dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', position);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', position); };
  }, [session, state.message, state.interim]);
  const active = state.phase !== 'idle';
  const label = state.phase === 'stopping' ? 'Cancel dictation' : active ? 'Stop dictation' : 'Dictate';
  return <>
    <button ref={button} type="button" className={['yard-dictation-button', className].filter(Boolean).join(' ')}
      aria-label={label} title={label} disabled={disabled} aria-pressed={active} aria-describedby={state.message ? id : undefined}
      data-dictating={active ? state.phase : undefined} onMouseDown={event => event.preventDefault()}
      onKeyDown={event => { if (event.key === 'Escape' && state.message) { event.preventDefault(); event.stopPropagation(); session.dismiss(); } }}
      onClick={() => {
        if (active) { session.stop(); return; }
        const support = dictationSupport(window as unknown as DictationEnvironment);
        if (!support.create) { session.explain(support.reason); return; }
        callbacks.current.onStart?.();
        session.start(support.create, text => callbacks.current.onText(text), navigator.language);
      }}>
      {active ? <Square size={size - 4} fill="currentColor" aria-hidden="true" /> : <Mic size={size} aria-hidden="true" />}
    </button>
    <div ref={popup} popover="manual" className="yard-dictation-status" data-error={state.error || undefined}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); session.dismiss(); } }}>
      <div id={id} role={state.error ? 'alert' : 'status'}>
        {state.message}
        {state.interim && <span className="yard-dictation-interim">{state.interim}</span>}
      </div>
      <button type="button" aria-label={active ? 'Cancel dictation' : 'Dismiss dictation message'} onClick={() => session.dismiss()}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  </>;
}
