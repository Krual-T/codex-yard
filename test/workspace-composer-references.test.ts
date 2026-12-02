import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerReferences, referenceFromPath, referenceMarkup, referenceSegments, referenceTextElements,
  type ComposerReference } from '../src/workspace/composer-references.ts';
import { messageLinkTarget } from '../src/workspace/message-link-target.ts';

test('explicit references retain Chinese paths, labels, line selections and remote conversation identity', () => {
  const file: ComposerReference = { kind: 'file', label: '中文 [计划] (v2).md', path: '/project/中文 空格/100% #?.md:27' };
  const directory: ComposerReference = { kind: 'directory', label: '目录', path: '/project/中文 目录' };
  const thread: ComposerReference = { kind: 'thread', label: '前面的讨论', path: 'thread://abc-123', hostId: 'ssh:remote' };
  const markup = [file, directory, thread].map(referenceMarkup).join(' 与 ');
  assert.deepEqual(referenceSegments(markup), [file, ' 与 ', { ...directory, path: directory.path + '/' }, ' 与 ',
    { ...thread, path: 'thread://abc-123?hostId=ssh%3Aremote' }]);
  const line = referenceMarkup({ ...file, path: '/project/选中.md#L7-L10' });
  assert.match(line, /#L7-L10\)$/);
  assert.equal(composerReferences(line)[0]?.path, '/project/选中.md#L7-L10');
  for (const path of ['C:\\中文 文件\\a.ts:2', '\\\\server\\共享\\a.txt']) {
    const reference: ComposerReference = { kind: 'file', label: 'Windows file', path };
    assert.deepEqual(referenceSegments(referenceMarkup(reference)), [reference]);
  }
});

test('resource and browser URLs stay compatible with the existing link classifier without double decoding', () => {
  const server = 'fixture server', uri = 'file:///中文 a%20.csv?key=one&two=2';
  const resource: ComposerReference = { kind: 'resource', label: '资源',
    path: 'mcp-resource://' + encodeURIComponent(server) + '/' + encodeURIComponent(uri) };
  const web: ComposerReference = { kind: 'web', label: '说明页', path: 'https://example.test/a%20b?q=a%26b#part' };
  const browser: ComposerReference = { kind: 'web', label: 'Current tab',
    path: 'plugin://browser?mention=tab-v1&browserId=chrome&tabId=4&url=' + encodeURIComponent(web.path) };
  for (const reference of [resource, web, browser]) {
    const markup = referenceMarkup(reference), href = /\]\((.+)\)$/.exec(markup)![1]!;
    assert.deepEqual(referenceSegments(markup), [reference]);
    assert.deepEqual(messageLinkTarget(href), messageLinkTarget(reference.path));
  }
  assert.deepEqual(messageLinkTarget(resource.path), { kind: 'mcp-resource', server, uri });
});

test('duplicate references keep every occurrence annotated and emit one native target', () => {
  const one: ComposerReference = { kind: 'app', label: 'App', path: 'app://connector_fixture' };
  const two = { ...one, label: '同一个应用' };
  const prefix = '中文🙂 ', first = referenceMarkup(one), second = referenceMarkup(two);
  const text = prefix + first + '，' + second;
  assert.deepEqual(composerReferences(text), [two]);
  const encoder = new TextEncoder(), elements = referenceTextElements(text);
  assert.deepEqual(elements, [
    { byteRange: { start: encoder.encode(prefix).length, end: encoder.encode(prefix + first).length }, placeholder: '@App' },
    { byteRange: { start: encoder.encode(prefix + first + '，').length, end: encoder.encode(text).length }, placeholder: '@同一个应用' },
  ]);
  for (const element of elements) {
    const bytes = encoder.encode(text).slice(element.byteRange.start, element.byteRange.end);
    assert.ok(new TextDecoder('utf-8', { fatal: true }).decode(bytes).startsWith('[@'));
  }
});

test('ordinary links and invalid references remain ordinary text', () => {
  const invalid = ['[@file](relative/path)', '[@bad](javascript:alert)', '[@bad](app://bad/id)',
    '[@bad](mcp-resource://server/%)', '[@bad](thread://abc?hostId=bad%2Fhost)', '[@bad](/path/%00)',
    '[ordinary](https://example.test)', '[$skill](/project/SKILL.md)', '[@plugin](plugin://browser@marketplace)', '[@unclosed[label](/path)'];
  for (const text of invalid) {
    assert.deepEqual(referenceSegments(text), [text]);
    assert.deepEqual(referenceTextElements(text), []);
  }
  for (const reference of [
    { kind: 'file', label: 'bad', path: 'relative/path' },
    { kind: 'app', label: 'bad', path: 'app://bad/id' },
    { kind: 'thread', label: 'bad', path: 'thread://abc', hostId: 'bad/host' },
    { kind: 'web', label: 'bad\nlabel', path: 'https://example.test' },
  ] as ComposerReference[]) assert.throws(() => referenceMarkup(reference));
  assert.equal(referenceFromPath('resource', 'mcp-resource://server/'), undefined);
});
