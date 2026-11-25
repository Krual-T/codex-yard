import { Check, ChevronDown, Circle, ClipboardList, Download, LoaderCircle, Maximize2, X } from 'lucide-react';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import type { ThreadItemSummary, TurnSummary } from '../../lib/codex-protocol.ts';
import { MessageBody } from './message-body.tsx';
import { MessageCopy } from './message-copy.tsx';
import { downloadWorkspaceBytes } from './save-workspace-file.ts';
import { conversationScope, usePendingMessages } from './pending-messages.ts';
import { WorkspaceRequestError } from './host.ts';
import { mergeLiveTurns, type TurnStream } from './turn-stream.ts';
import { latestPlanProposal } from './turn-state-events.ts';
import type { TurnPlan } from './turn-types.ts';
export { latestPlanProposal } from './turn-state-events.ts';
import './turn-state.css';
const unknownPlanDelivery = 'Delivery is unknown. Check the conversation before sending again.';

export function PlanCard({ item, active, navigationId }: { item: ThreadItemSummary; active: boolean; navigationId?: string }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const text = typeof item.text === 'string' ? item.text : '';
  if (!text.trim()) return null;
  return <article className="yard-source-plan-card" aria-label="Plan" data-source-plan-card="" data-message-navigation-id={navigationId}>
    <header><span><ClipboardList size={16} aria-hidden="true" />Plan</span>
      <div className="yard-source-plan-actions">
        <button type="button" className="yard-source-message-icon" title="Download plan" aria-label="Download plan"
          onClick={() => downloadWorkspaceBytes(new TextEncoder().encode(text), 'plan.md')}><Download size={14} aria-hidden="true" /></button>
        <MessageCopy label="Copy plan" text={text} />
        <button type="button" className="yard-source-message-icon" title="Expand plan" aria-label="Expand plan" aria-haspopup="dialog"
          onClick={() => { setExpanded(true); modal.current?.showModal(); }}><Maximize2 size={14} aria-hidden="true" /></button>
      </div>
    </header>
    <MessageBody text={text} streaming={active} />
    <dialog ref={modal} className="yard-source-plan-dialog" aria-label="Expanded plan" onClose={() => setExpanded(false)}
      onClick={event => { if (event.target === event.currentTarget) modal.current?.close(); }}>
      <header><h2>Plan</h2><div className="yard-source-plan-actions"><MessageCopy label="Copy plan" text={text} />
        <button type="button" className="yard-source-message-icon" title="Close plan" aria-label="Close plan"
          onClick={() => modal.current?.close()}><X size={16} aria-hidden="true" /></button></div></header>
      {expanded && <MessageBody text={text} streaming={active} />}
    </dialog>
  </article>;
}

export function PlanProgress({ plan }: { plan: TurnPlan }) {
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const completed = plan.steps.filter(step => step.status === 'completed').length;
  const active = plan.steps.findIndex(step => step.status === 'inProgress');
  const step = active >= 0 ? active + 1 : Math.min(completed + 1, plan.steps.length);
  if (!plan.steps.length) return null;
  return <div className="yard-source-plan-progress" onPointerEnter={event => { if (event.pointerType === 'mouse') setExpanded(true); }}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && !event.currentTarget.contains(document.activeElement)) setExpanded(false);
    }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}>
    <button type="button" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(value => !value)}>
      <progress value={completed} max={plan.steps.length} aria-label="Completed plan steps" />
      <span aria-live="polite">Step {step} / {plan.steps.length}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    {expanded && <section id={bodyId} aria-label="Plan progress" className="yard-source-plan-steps">
      {plan.explanation && <p dir="auto">{plan.explanation}</p>}
      <ol>{plan.steps.map(({ step, status }, index) => <li key={index} data-status={status}>
        {status === 'completed' ? <Check size={14} aria-hidden="true" /> : status === 'inProgress'
          ? <LoaderCircle className="yard-source-state-spinner" size={14} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
        <span dir="auto">{step}</span><span className="sr-only">{status === 'inProgress' ? 'In progress' : status === 'completed' ? 'Completed' : 'Pending'}</span>
      </li>)}</ol>
    </section>}
  </div>;
}

/** The caller owns the existing send and settings-write lifecycle. An
 * unsuccessful or uncertain delivery leaves this request available to review. */
type PlanControlsProps = {
  stream: TurnStream; historyTurns?: readonly TurnSummary[]; blocked?: boolean; showProposal?: boolean;
  onImplement(planText: string): Promise<void>; onFeedback(text: string): Promise<void>; onDismiss(): Promise<void>;
};
export function TurnPlanControls(props: PlanControlsProps) {
  const { stream, historyTurns, blocked, showProposal = true } = props;
  const live = useSyncExternalStore(stream.subscribe, stream.read);
  const deliveryUnknown = usePendingMessages(conversationScope(stream.threadId, stream.hostId))
    .some(message => message.deliveryUnknown);
  const turns = mergeLiveTurns(historyTurns, live);
  const latest = turns.at(-1);
  const proposal = latestPlanProposal(turns);
  if (latest?.status === 'inProgress' && latest.plan) return blocked ? null : <PlanProgress key={latest.id} plan={latest.plan} />;
  // Composer also blocks while this proposal is being sent. Preserve the
  // mounted request so its feedback, rejection and unknown-delivery lock survive.
  return proposal && showProposal ? <PlanImplementation key={proposal.turnId + ':' + proposal.itemId}
    {...props} proposal={proposal} deliveryUnknown={deliveryUnknown} /> : null;
}

function PlanImplementation({ stream, blocked, onImplement, onFeedback, onDismiss, proposal, deliveryUnknown }: PlanControlsProps & {
  proposal: NonNullable<ReturnType<typeof latestPlanProposal>>; deliveryUnknown: boolean;
}) {
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const sending = useRef(false);
  const headingId = useId();
  const locked = uncertain || deliveryUnknown;
  const disabled = blocked || pending || locked;
  async function respond(action: 'implement' | 'feedback' | 'dismiss') {
    if (blocked || locked || sending.current || action === 'feedback' && !feedback.trim()) return;
    sending.current = true; setPending(true); setError(undefined);
    try {
      if (action === 'implement') await onImplement(proposal.text);
      else if (action === 'feedback') await onFeedback(feedback.trim());
      else await onDismiss();
      stream.resolvePlan(proposal.turnId);
      setFeedback('');
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.uncertain) {
        setUncertain(true);
        setError(unknownPlanDelivery);
      } else setError(error instanceof Error ? error.message : String(error));
    }
    finally { sending.current = false; setPending(false); }
  }
  return <section key={proposal.itemId} className="yard-source-plan-implementation yard-source-approval" aria-labelledby={headingId}
    aria-busy={pending} hidden={blocked && !pending && !locked} data-source-plan-implementation="" onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); void respond('dismiss'); }
    }}>
    <div className="yard-source-plan-implementation-heading"><h3 id={headingId}>Implement this plan?</h3>
      <button type="button" aria-label="Dismiss plan" title="Dismiss plan" disabled={disabled} onClick={() => void respond('dismiss')}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
    <button type="button" className="yard-source-plan-implement" disabled={disabled} onClick={() => void respond('implement')}>
      Yes, implement this plan
    </button>
    <div className="yard-source-plan-feedback">
      <textarea aria-label="Plan feedback" placeholder="No, and tell ChatGPT what to do differently" rows={1}
        value={feedback} disabled={disabled} onChange={event => setFeedback(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && feedback.trim()) {
            event.preventDefault(); void respond('feedback');
          }
        }} />
      <button type="button" disabled={disabled || !feedback.trim()} onClick={() => void respond('feedback')}>Send feedback</button>
    </div>
    {(error || deliveryUnknown) && <p role="alert">{error ?? unknownPlanDelivery}</p>}
  </section>;
}
