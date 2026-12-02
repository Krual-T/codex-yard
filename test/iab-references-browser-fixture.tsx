// Only in-memory tab state; never connects to a Browser plugin or profile.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IabBrowserPanel } from '../src/browser-reuse/iab-panel.tsx';
import type { IabPanelRequest, IabPanelState } from '../src/browser-reuse/iab-protocol.ts';
import { ScopedComposerContext, useComposerWebReferences } from '../src/workspace/composer-context.tsx';
import { readComposerWebReferences } from '../src/workspace/composer-context-model.ts';
import type { ComposerReference } from '../src/workspace/composer-references.ts';

const sessions = new Map<string, IabPanelState>([
  ['fixture-session', { tabs: [
    { id: 37, title: '中文 [标签页]🙂 & value', url: 'https://example.test/中文?q=a%26b&part=two#段落', active: true },
    { id: 38, title: 'Retained tab', url: 'https://example.test/retained', active: false },
  ], selectedTabId: 37 }],
  ['other-session', { tabs: [{ id: 51, title: 'Other session', url: 'https://other.test/page', active: true }], selectedTabId: 51 }],
]);
const requests: IabPanelRequest[] = [];
const inserted: { scope: string; reference: ComposerReference }[] = [];
async function request(value: IabPanelRequest): Promise<IabPanelState> {
  requests.push({ ...value });
  const state = sessions.get(value.sessionId)!;
  const tab = state.tabs.find(tab => tab.id === value.tabId);
  if (value.operation === 'navigate' && tab) { tab.url = value.url!; tab.title = '导航后🙂'; }
  if (value.operation === 'select' && tab) state.selectedTabId = tab.id;
  if (value.operation === 'close') {
    state.tabs = state.tabs.filter(tab => tab.id !== value.tabId);
    state.selectedTabId = state.tabs[0]?.id;
  }
  return structuredClone(state);
}

export type IabReferenceFixtureSnapshot = {
  requests: IabPanelRequest[];
  sessions: [string, IabPanelState][];
  inserted: { scope: string; reference: ComposerReference }[];
  originalScope: readonly ComposerReference[];
};
declare global { interface Window { iabReferenceFixture: { snapshot(): IabReferenceFixtureSnapshot } } }
window.iabReferenceFixture = { snapshot: () => structuredClone({ requests, sessions: [...sessions], inserted,
  originalScope: readComposerWebReferences('local', 'fixture-session') }) };

function ReferenceMenu({ scope, choose }: { scope: string; choose(reference: ComposerReference): void }) {
  const references = useComposerWebReferences('local', scope);
  const [query, setQuery] = useState('@');
  return <section aria-label="Reference picker"><input aria-label="Composer reference query" value={query} onChange={event => setQuery(event.target.value)} />
    {query.startsWith('@') && <div role="listbox" aria-label="References">{references.filter(reference =>
      (reference.label + reference.path).toLocaleLowerCase().includes(query.slice(1).toLocaleLowerCase())).map(reference =>
      <button type="button" role="option" key={reference.path} data-reference-path={reference.path} onClick={() => choose(reference)}>{reference.label}</button>)}</div>}
  </section>;
}

function Fixture() {
  const [scope, setScope] = useState('fixture-session'), [mounted, setMounted] = useState(true);
  const [last, setLast] = useState('');
  const insert = (reference: ComposerReference) => { inserted.push({ scope, reference }); setLast(reference.path); };
  return <main><button type="button" onClick={() => setMounted(value => !value)}>Toggle panel</button>
    <button type="button" onClick={() => setScope(value => value === 'fixture-session' ? 'other-session' : 'fixture-session')}>Switch scope</button>
    <output aria-label="Inserted reference">{last}</output>
    <ScopedComposerContext scope={scope} hostId="local" threadId={scope} insertReference={insert}>
      <ReferenceMenu scope={scope} choose={insert} />
      {mounted && <IabBrowserPanel key={scope} sessionId={scope} request={request} />}
    </ScopedComposerContext>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
