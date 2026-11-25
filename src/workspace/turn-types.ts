import type { TurnSummary } from '../../lib/codex-protocol.ts';

export type PlanStep = { step: string; status: 'pending' | 'inProgress' | 'completed' };
export type TurnPlan = { explanation: string | null; steps: readonly PlanStep[] };
export type HookEntry = { kind: 'error' | 'warning' | 'stop' | 'feedback'; text: string };
export type HookRun = {
  id: string; eventName: string; source: string; status: 'running' | 'completed' | 'failed' | 'blocked' | 'stopped';
  statusMessage: string | null; completedAt: number | null; entries: readonly HookEntry[];
};
export type ObservedHookRun = { id: string; run: HookRun };
export type WorkspaceTurn = TurnSummary & {
  diff?: string; retryMessage?: string; plan?: TurnPlan; planResolved?: boolean; hookRuns?: readonly ObservedHookRun[];
  /** Admission hooks can finish before the backend allocates a turn. */
  hookAdmission?: true;
  /** A blocked admission precedes the next actual turn, across summary reads. */
  hookAdmissionBeforeTurnId?: string;
};
