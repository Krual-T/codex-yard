import { ChevronRight, CircleAlert, LoaderCircle, ShieldCheck } from 'lucide-react';
import { useId } from 'react';
import { record } from '../native/protocol.ts';
import type { ThreadItemSummary } from '../../lib/codex-protocol.ts';
import { PageDialog } from './page-controls.tsx';
import type { ObservedHookRun, WorkspaceTurn } from './turn-types.ts';
import './turn-state.css';

const hookStatuses: Record<string, string> = { completed: 'Completed', blocked: 'Blocked', failed: 'Failed', stopped: 'Stopped' };
const hookSources: Record<string, string> = { system: 'Admin', mdm: 'Admin', cloudRequirements: 'Admin', cloudManagedConfig: 'Admin',
  legacyManagedConfigFile: 'Admin', legacyManagedConfigMdm: 'Admin', user: 'User', project: 'Project', plugin: 'Plugin', sessionFlags: 'Session' };
const hookOutputs = { warning: 'Message', feedback: 'Feedback', error: 'Error', stop: 'Stop reason' };

export function HookStatsDialog({ runs, close }: { runs: readonly ObservedHookRun[]; close(): void }) {
  const historyId = useId();
  return <PageDialog title="Hook stats" close={close}>
    <div className="yard-source-hook-stats" data-source-hook-stats="">
      <dl>
        <dt>Runs</dt><dd>{runs.length}</dd>
        <dt>Blocked</dt><dd>{runs.filter(({ run }) => run.status === 'blocked').length}</dd>
        <dt>Failed</dt><dd>{runs.filter(({ run }) => run.status === 'failed').length}</dd>
      </dl>
      <h3 id={historyId}>Run history</h3>
      <ul aria-labelledby={historyId} tabIndex={0}>{runs.map(({ id, run }) => <li key={id}>
        <details data-status={run.status}>
          <summary>
            <span><ChevronRight size={14} aria-hidden="true" />{hookStatuses[run.status] ?? 'Unknown'}</span>
            <span>{run.eventName.charAt(0).toUpperCase() + run.eventName.slice(1)}</span>
            <span>{hookSources[run.source] ?? 'Unknown'}</span>
          </summary>
          {run.statusMessage?.trim() && <p dir="auto">{run.statusMessage.trim()}</p>}
          {run.entries.map(({ kind, text }, index) => <div key={index} data-kind={kind}>
            <span>{hookOutputs[kind]}</span><p dir="auto">{text}</p>
          </div>)}
          {!run.entries.length && run.status !== 'completed' && <p>{run.status === 'blocked' ? 'The hook did not provide a reason'
            : run.status === 'failed' ? 'The hook did not provide error details' : 'The hook did not provide a stop reason'}</p>}
        </details>
      </li>)}</ul>
    </div>
  </PageDialog>;
}

export function TurnStateNotices({ turn }: { turn: WorkspaceTurn }) {
  const hooks = turn.hookRuns ?? [];
  const blockedPrompts = hooks.filter(({ run }) => run.status === 'blocked' && run.eventName === 'userPromptSubmit');
  const feedback = hooks.flatMap(({ id, run }) => run.status !== 'running' && run.eventName === 'stop' ? run.entries.filter(entry => entry.kind === 'feedback')
    .map((entry, index) => ({ id: id + ':' + index, source: run.source, text: entry.text })) : []);
  return <>
    {turn.items.filter(item => item.type === 'modelRerouted' && item.reason === 'highRiskCyberActivity').map(item =>
      <p key={item.id} className="yard-source-state-notice" role="status" data-source-model-rerouted="">
        <CircleAlert size={15} aria-hidden="true" />
        <span>This request was routed from {String(item.fromModel)} to {String(item.toModel)} for high-risk cybersecurity activity.</span>
      </p>)}
    {blockedPrompts.map(({ id, run }) => <div key={id} className="yard-source-hook-feedback" role="status">
      <strong>Hook blocked this prompt</strong>
      {run.statusMessage?.trim() && <p dir="auto">{run.statusMessage.trim()}</p>}
      {run.entries.map(({ text }, index) => <p key={index} dir="auto">{text}</p>)}
    </div>)}
    {feedback.map(entry => <div key={entry.id} className="yard-source-hook-feedback" role="status">
      <strong>{entry.source} hook feedback</strong><p dir="auto">{entry.text}</p>
    </div>)}
  </>;
}

function reviewAction(value: unknown): string | undefined {
  const action = record(value);
  if (action.type === 'command' && typeof action.command === 'string') return action.command;
  if (action.type === 'execve' && typeof action.program === 'string') return [action.program,
    ...(Array.isArray(action.argv) ? action.argv.filter((arg): arg is string => typeof arg === 'string') : [])].join(' ');
  if (action.type === 'writeStdin' && typeof action.stdin === 'string') return action.stdin;
  if (action.type === 'applyPatch' && Array.isArray(action.files)) return action.files.filter(file => typeof file === 'string').join('\n');
  if (action.type === 'networkAccess' && typeof action.host === 'string') return action.host;
  if (action.type === 'mcpToolCall' && typeof action.server === 'string' && typeof action.toolName === 'string') return action.server + ' / ' + action.toolName;
  if (action.type === 'requestPermissions' && typeof action.reason === 'string') return action.reason;
}

export function ApprovalReviewActivity({ item, active }: { item: ThreadItemSummary; active: boolean }) {
  if (item.status === 'approved') return null;
  const ongoing = item.status === 'inProgress' && active;
  const label = ongoing ? 'Reviewing approval' : item.status === 'denied' ? 'Automatic approval review rejected this action'
    : item.status === 'timedOut' ? 'Automatic approval review timed out' : 'Automatic approval review stopped';
  const action = reviewAction(item.action);
  return <section className="yard-source-approval-review" aria-label="Automatic approval review" data-status={item.status}>
    <div>{ongoing ? <LoaderCircle size={15} className="yard-source-state-spinner" aria-hidden="true" /> : <ShieldCheck size={15} aria-hidden="true" />}
      <strong role={ongoing ? 'status' : undefined}>{label}</strong>
    </div>
    {action && <pre dir="auto">{action}</pre>}
    {typeof item.rationale === 'string' && item.rationale && <p dir="auto">{item.rationale}</p>}
  </section>;
}
