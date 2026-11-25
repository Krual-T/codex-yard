import { record } from '../native/protocol.ts';

export const decisionLabels = { decline: 'Deny', cancel: 'Cancel', acceptForSession: 'Allow for this session', accept: 'Allow once' } as const;
export type BasicDecision = keyof typeof decisionLabels;
type ExecAmendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } };
type NetworkAmendment = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: string; action: 'allow' | 'deny' } } };
export type CommandDecision = BasicDecision | ExecAmendment | NetworkAmendment;
export type ApprovalChoice = { decision: CommandDecision; label: string; detail?: string; scoped: boolean };

/** Keep the server's decision payload intact, including policy objects. An
 * explicit availableDecisions list restricts what this prompt can grant. */
export function commandApprovalChoices(params: Record<string, unknown>, hasTarget = true): ApprovalChoice[] {
  const offered = Array.isArray(params.availableDecisions) ? params.availableDecisions : [
    'accept', 'decline',
    ...(params.proposedExecpolicyAmendment ? [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: params.proposedExecpolicyAmendment } }] : []),
    ...(Array.isArray(params.proposedNetworkPolicyAmendments) ? params.proposedNetworkPolicyAmendments.filter(value => record(value).action === 'allow')
      .map(value => ({ applyNetworkPolicyAmendment: { network_policy_amendment: value } })) : []),
  ];
  const choices: ApprovalChoice[] = [];
  const seen = new Set<string>();
  for (const decision of offered) {
    let choice: ApprovalChoice | undefined;
    if (typeof decision === 'string' && Object.hasOwn(decisionLabels, decision)) {
      if (!hasTarget && decision !== 'decline' && decision !== 'cancel') continue;
      choice = { decision: decision as BasicDecision, label: decisionLabels[decision as BasicDecision], scoped: decision === 'acceptForSession' };
    } else if (hasTarget) {
      const object = record(decision);
      const exec = record(object.acceptWithExecpolicyAmendment).execpolicy_amendment;
      const network = record(record(object.applyNetworkPolicyAmendment).network_policy_amendment);
      if (Array.isArray(exec) && exec.length && exec.every(value => typeof value === 'string' && value.length)) {
        choice = { decision: decision as ExecAmendment, label: 'Allow similar commands', detail: 'Allow commands that start with ' + exec.join(' '), scoped: true };
      } else if (typeof network.host === 'string' && network.host && (network.action === 'allow' || network.action === 'deny')) {
        choice = { decision: decision as NetworkAmendment,
          label: (network.action === 'allow' ? 'Allow connections to ' : 'Block connections to ') + network.host, scoped: true };
      }
    }
    if (!choice) continue;
    const key = JSON.stringify(choice.decision);
    if (!seen.has(key)) { seen.add(key); choices.push(choice); }
  }
  return choices;
}
