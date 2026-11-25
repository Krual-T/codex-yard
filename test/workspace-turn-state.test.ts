import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { TurnSummary } from '../lib/codex-protocol.ts';
import { commandApprovalChoices } from '../src/workspace/turn-approval-decisions.ts';
import { applyTurnItemEvent } from '../src/workspace/turn-item-events.ts';
import { latestPlanProposal, readHookRun, readTurnPlan, reviewEvent, upsertHookRun } from '../src/workspace/turn-state-events.ts';
import { mergeLiveTurns, TurnStream } from '../src/workspace/turn-stream.ts';
import { turnTimeline } from '../src/workspace/turn-timeline.ts';

function fixture(context: TestContext, hostId = 'local') {
  const browser = new EventTarget();
  let frame: FrameRequestCallback | undefined;
  Object.assign(browser, { requestAnimationFrame(callback: FrameRequestCallback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = undefined; } });
  const stream = new TurnStream('thread', hostId);
  context.after(() => stream.disconnect());
  for (const [key, value] of Object.entries({ window: browser, location: { origin: 'http://workspace.test' } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    context.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
  stream.connect();
  return { stream, flush() { const callback = frame; frame = undefined; callback?.(0); },
    notify(method: string, params: Record<string, unknown>, sourceHost = hostId) {
      const event = new MessageEvent('message', { origin: 'http://workspace.test', data: {
        type: 'mcp-notification', hostId: sourceHost, method, params: { threadId: 'thread', turnId: 'turn', ...params },
      } });
      Object.defineProperty(event, 'source', { value: browser });
      browser.dispatchEvent(event);
    } };
}

test('structured plan progress and independent plan cards survive terminal summaries without resurrecting work', context => {
  const { stream, flush, notify } = fixture(context);
  const prompt = { id: 'prompt', type: 'userMessage' };
  const plan = { id: 'proposal', type: 'plan', text: '# Plan\n\nBuild the fixture.' };
  const summary: TurnSummary = { id: 'turn', status: 'completed', itemsView: 'summary', items: [prompt] };
  notify('turn/started', { turn: { ...summary, status: 'inProgress', itemsView: 'full' } });
  notify('turn/plan/updated', { explanation: 'Two steps', plan: [
    { step: 'Read the fixture', status: 'completed' }, { step: 'Build the fixture', status: 'inProgress' },
  ] });
  notify('item/completed', { item: { id: 'tool', type: 'commandExecution', status: 'completed' } });
  notify('item/completed', { item: plan });
  notify('turn/completed', { turn: summary });
  stream.persisted([summary]);
  flush();
  const merged = mergeLiveTurns([summary], stream.read());
  assert.equal(merged[0]?.plan?.steps[1]?.status, 'inProgress');
  assert.deepEqual(merged[0]?.items.map(item => item.id), ['prompt', 'proposal']);
  assert.equal(latestPlanProposal(merged)?.text, plan.text);
  assert.deepEqual(turnTimeline(merged[0]!.items, false).map(block => block.kind), ['prompt', 'plan']);
  stream.resolvePlan('turn'); flush();
  assert.equal(latestPlanProposal(mergeLiveTurns([summary], stream.read())), undefined);
  notify('turn/plan/updated', { plan: [{ step: 'Late stale plan', status: 'pending' }] }); flush();
  assert.equal(stream.read()[0]?.status, 'completed');
  assert.equal(stream.read()[0]?.plan?.steps[1]?.status, 'inProgress');
});

test('plan parsers reject invalid states and a later turn retires the implementation prompt', () => {
  assert.equal(readTurnPlan({ plan: [{ step: 'Step', status: 'unknown' }] }), undefined);
  assert.equal(readTurnPlan({ plan: [{ step: '', status: 'pending' }] }), undefined);
  assert.deepEqual(readTurnPlan({ plan: [], explanation: null }), { steps: [], explanation: null });
  const proposal: TurnSummary = { id: 'old', status: 'completed', items: [{ id: 'plan', type: 'plan', text: 'Completed plan' }] };
  assert.equal(latestPlanProposal([proposal, { id: 'new', status: 'inProgress', items: [] }]), undefined);
});

test('compaction lifecycle keeps start, completion and source after a saved summary replaces tool activity', context => {
  const { stream, flush, notify } = fixture(context);
  const start = { id: 'compaction', type: 'contextCompaction', source: 'manual' };
  const started = applyTurnItemEvent('item/started', { item: start, startedAtMs: 1000 });
  assert.equal(started?.completed, false);
  assert.equal(started?.startedAtMs, 1000);
  const completed = applyTurnItemEvent('item/completed', { item: { id: start.id, type: start.type } }, started);
  assert.equal(completed?.completed, true);
  assert.equal(completed?.source, 'manual');
  notify('item/started', { item: { ...start, source: 'automatic' }, startedAtMs: 2000 }); flush();
  assert.equal(stream.read()[0]?.items[0]?.completed, false);
  notify('item/completed', { item: { id: start.id, type: start.type } });
  const summary: TurnSummary = { id: 'turn', status: 'completed', itemsView: 'summary', items: [] };
  notify('turn/completed', { turn: summary }); stream.persisted([summary]); flush();
  assert.equal(mergeLiveTurns([summary], stream.read())[0]?.items[0]?.completed, true);
});

test('Hooks preserve blocking feedback before turn admission, then accept completion after a terminal turn', context => {
  const { stream, flush, notify } = fixture(context);
  const hook = { id: 'hook', eventName: 'userPromptSubmit', source: 'project', status: 'running', entries: [], completedAt: null };
  notify('hook/started', { turnId: null, run: hook }); flush();
  assert.equal(stream.read()[0]?.hookAdmission, true);
  assert.equal(stream.read()[0]?.status, 'completed', 'admission hooks do not create an interruptible backend turn');
  notify('hook/completed', { turnId: null, run: { ...hook, status: 'blocked', completedAt: 10,
    entries: [{ kind: 'feedback', text: 'Choose a fixture directory.' }, { kind: 'context', text: 'Private model context' }] } }); flush();
  assert.equal(stream.read()[0]?.hookRuns?.length, 1);
  assert.equal(stream.read()[0]?.hookRuns?.[0]?.run.status, 'blocked');
  assert.deepEqual(stream.read()[0]?.hookRuns?.[0]?.run.entries, [{ kind: 'feedback', text: 'Choose a fixture directory.' }]);
  notify('turn/started', { turn: { id: 'turn', status: 'inProgress', items: [] } });
  notify('hook/started', { run: { ...hook, id: 'stop-hook', eventName: 'stop' } });
  notify('turn/completed', { turn: { id: 'turn', status: 'completed', items: [] } });
  notify('hook/completed', { run: { ...hook, id: 'stop-hook', eventName: 'stop', status: 'completed', completedAt: 20,
    entries: [{ kind: 'feedback', text: 'The fixture is ready.' }] } }); flush();
  assert.equal(stream.read().find(turn => turn.id === 'turn')?.hookRuns?.[0]?.run.entries[0]?.text, 'The fixture is ready.');
  assert.equal(stream.read().find(turn => turn.hookAdmission)?.hookRuns?.[0]?.run.status, 'blocked');
});

test('a successful admission Hook rebinds to the backend turn without duplicating its result', context => {
  const { stream, flush, notify } = fixture(context);
  const hook = { id: 'hook', eventName: 'userPromptSubmit', source: 'user', status: 'completed', completedAt: 10, entries: [] };
  notify('hook/completed', { turnId: null, run: hook });
  notify('turn/started', { turn: { id: 'turn', status: 'inProgress', items: [] } }); flush();
  assert.equal(stream.read().length, 1);
  assert.equal(stream.read()[0]?.id, 'turn');
  assert.equal(stream.read()[0]?.hookRuns?.length, 1);
  const repeated = upsertHookRun(stream.read()[0]?.hookRuns, readHookRun({ ...hook, completedAt: 20 })!);
  assert.equal(repeated.length, 2, 'a reused hook ID may execute again');
  assert.equal(upsertHookRun(repeated, readHookRun({ ...hook, completedAt: 20 })!).length, 2, 'a repeated completion is one execution');
});

test('a blocked admission remains before the next real turn after a canonical summary refresh', context => {
  const { stream, flush, notify } = fixture(context);
  notify('hook/completed', { turnId: null, run: { id: 'blocked-admission', eventName: 'userPromptSubmit', source: 'project',
    status: 'blocked', completedAt: 10, entries: [{ kind: 'feedback', text: 'Pick another directory.' }] } });
  const saved: TurnSummary = { id: 'next-turn', status: 'completed', itemsView: 'full',
    items: [{ id: 'next-plan', type: 'plan', text: 'The next actual plan.' }] };
  notify('turn/started', { turn: { ...saved, status: 'inProgress' } });
  notify('turn/completed', { turn: saved });
  stream.persisted([saved]); flush();
  const merged = mergeLiveTurns([saved], stream.read());
  assert.deepEqual(merged.map(turn => turn.id), ['hook-admission:blocked-admission', 'next-turn']);
  assert.equal(merged[0]?.hookRuns?.[0]?.run.entries[0]?.text, 'Pick another directory.');
  assert.equal(latestPlanProposal(merged)?.itemId, 'next-plan');
  assert.deepEqual(mergeLiveTurns([{ id: 'later-window', status: 'completed', items: [] }], stream.read()).map(turn => turn.id), ['later-window']);
});

test('model reroutes and actual automatic-review lifecycles remain scoped to their host and survive completion', async context => {
  const { stream, flush, notify } = fixture(context, 'remote');
  const review = { reviewId: 'review', startedAtMs: 100, targetItemId: 'command',
    action: { type: 'command', command: 'printf fixture' }, review: { status: 'inProgress', rationale: null } };
  notify('item/guardianApprovalReview/started', review, 'local'); flush();
  assert.equal(stream.read().length, 0);
  notify('item/guardianApprovalReview/started', review);
  notify('item/guardianApprovalReview/completed', { ...review, completedAtMs: 120,
    review: { status: 'denied', rationale: 'This fixture action was not requested.' } });
  notify('item/autoApprovalReview/started', review);
  notify('model/rerouted', { fromModel: 'model-one', toModel: 'model-two', reason: 'highRiskCyberActivity' });
  const summary: TurnSummary = { id: 'turn', status: 'completed', itemsView: 'summary', items: [] };
  notify('turn/completed', { turn: summary }); stream.persisted([summary]); flush();
  const merged = mergeLiveTurns([summary], stream.read())[0]!;
  assert.equal(merged.items.filter(item => item.type === 'automaticApprovalReview').length, 1);
  assert.equal(merged.items.find(item => item.type === 'automaticApprovalReview')?.status, 'denied');
  assert.equal(merged.items.find(item => item.type === 'modelRerouted')?.reason, 'highRiskCyberActivity');
  assert.equal(reviewEvent('item/guardianApprovalReview/started', { ...review, review: { status: 'unverified' } }), undefined);
  const inspected = await stream.readActivity('turn', async () => []); flush();
  assert.equal(inspected.find(item => item.type === 'automaticApprovalReview')?.status, 'denied', 'full public items do not contain notification-only reviews');
  assert.equal(stream.read()[0]?.items.find(item => item.type === 'modelRerouted')?.reason, 'highRiskCyberActivity');
  assert.equal(mergeLiveTurns([{ ...summary, itemsView: 'full' }], stream.read())[0]?.items.length, 2);
});

test('command and network policy choices preserve offered object replies and explicit decision restrictions', () => {
  const exec = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['printf'] } };
  const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'fixture.test', action: 'allow' as const } } };
  const choices = commandApprovalChoices({ availableDecisions: ['accept', exec, network, 'decline'] });
  assert.deepEqual(choices.map(choice => choice.label), ['Allow once', 'Allow similar commands', 'Allow connections to fixture.test', 'Deny']);
  assert.equal(choices[1]?.decision, exec);
  assert.equal(choices[2]?.decision, network);
  assert.deepEqual(commandApprovalChoices({ availableDecisions: ['decline'], proposedExecpolicyAmendment: ['printf'] })
    .map(choice => choice.decision), ['decline']);
  assert.deepEqual(commandApprovalChoices({ availableDecisions: ['accept', exec, 'decline'] }, false).map(choice => choice.decision), ['decline']);
  assert.equal(commandApprovalChoices({ availableDecisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: [] } }] }).length, 0);
});
