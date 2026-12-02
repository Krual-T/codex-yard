import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iabTabReference } from '../src/browser-reuse/iab-references.ts';
import { messageLinkTarget } from '../src/workspace/message-link-target.ts';
import { referenceMarkup, referenceSegments, referenceTextElements } from '../src/workspace/composer-references.ts';

test('IAB references use real session and tab IDs with the accepted title and URL snapshot', () => {
  const tab = { id: 37, title: '中文 [标签页]🙂 & value', url: 'https://example.test/中文?q=a%26b&part=two#段落', active: true };
  const reference = iabTabReference('fixture-session', tab)!;
  assert.equal(reference.kind, 'web');
  assert.equal(reference.label, tab.title);
  assert.match(reference.path, /^plugin:\/\/browser\?mention=tab-v1&browserId=fixture-session&tabId=37&/);
  const query = new URLSearchParams(reference.path.split('?')[1]);
  assert.equal(query.get('browserId'), 'fixture-session');
  assert.equal(query.get('tabId'), '37');
  assert.equal(query.get('title'), tab.title);
  assert.equal(query.get('url'), tab.url);
  assert.deepEqual(messageLinkTarget(reference.path), { kind: 'browser-tab', href: new URL(tab.url).href });
  const markup = referenceMarkup(reference);
  assert.deepEqual(referenceSegments(markup), [reference]);
  const text = '前缀🙂 ' + markup, [element] = referenceTextElements(text), encoded = new TextEncoder().encode(text);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(encoded.slice(element!.byteRange.start, element!.byteRange.end)), markup);
});

test('IAB references keep an empty title snapshot while using its hostname as the visible label', () => {
  const reference = iabTabReference('session-1', { id: 1, title: '', url: 'https://example.test/', active: false })!;
  assert.equal(reference.label, 'example.test');
  assert.equal(new URLSearchParams(reference.path.split('?')[1]).get('title'), '');
});

test('IAB does not manufacture references for missing IDs, blank tabs or non-web destinations', () => {
  const tab = { id: 1, title: 'Tab', url: 'https://example.test/', active: true };
  for (const value of [0, -1, 1.5, Number.NaN]) assert.equal(iabTabReference('session', { ...tab, id: value }), undefined);
  for (const url of ['about:blank', 'file:///tmp/page.html', 'javascript:alert(1)', 'https://user:pass@example.test/']) {
    assert.equal(iabTabReference('session', { ...tab, url }), undefined);
  }
  for (const sessionId of ['', '../another', 'session\nother']) assert.equal(iabTabReference(sessionId, tab), undefined);
});
