import assert from 'node:assert/strict';
import test from 'node:test';
import { walkTokens, type Tokens } from 'marked';
import { citationFile, hiddenMessageDirectives, type MessageDirective } from '../src/workspace/message-directives.ts';
import { lexMessage, linkedWorkspaceOutputs } from '../src/workspace/output-files.ts';
import { messageLinkTarget } from '../src/workspace/message-link-target.ts';
import { fileFromLink } from '../src/workspace/output-types.ts';
import { agentItem, fixtureTurn } from './fake-codex.ts';

function directives(text: string) {
  const found: MessageDirective[] = [];
  walkTokens(lexMessage(text), token => { if (token.type === 'message-directive') found.push(token as MessageDirective); });
  return found;
}

test('File citations remain inline and parse literal Unicode, percent, hash and quoted braces in filenames', () => {
  const text = '成稿：:codex-file-citation{path="/tmp/项目/进度 {50%} #1.docx" purpose="output"}\n\nNext';
  const tokens = lexMessage(text);
  assert.equal(tokens[0]?.type, 'paragraph');
  assert.equal((tokens[0] as Tokens.Paragraph).tokens[1]?.type, 'message-directive');
  const [citation] = directives(text);
  assert.deepEqual(citationFile(citation!.attributes, '/tmp/项目'), { path: '/tmp/项目/进度 {50%} #1.docx', name: '进度 {50%} #1.docx', preview: 'office' });
  assert.equal(directives(':codex-file-citation{path="a &amp; b.pdf"}')[0]?.attributes.path, 'a & b.pdf');
  assert.equal(citationFile({ path: '报告 #1%.pdf' }, '/tmp/project')?.path, '/tmp/project/报告 #1%.pdf');
  assert.equal(citationFile({ path: 'sandbox:/tmp/报告 #1%.pdf' }, '')?.path, '/tmp/报告 #1%.pdf');
});

test('Directive containers retain nested Markdown, nested directives and fenced literal delimiters', () => {
  const [details] = directives(':::github-details{summary="Review" open="true"}\n**Finding**\n\n```text\n:::\n```\n\n'
    + ':::task-stub{title="Follow up"}\nCheck the finding.\n:::\n\nAfter\n:::\n\nOutside');
  assert.equal(details!.name, 'github-details');
  assert.equal(details!.complete, true);
  assert.equal(details!.tokens?.[0]?.type, 'paragraph');
  assert.equal((details!.tokens?.find(token => token.type === 'code') as Tokens.Code).text, ':::');
  assert.ok(details!.text.endsWith('After'));
  assert.equal(directives(details!.text).find(token => token.name === 'task-stub')?.text, 'Check the finding.');
});

test('Native references leave code and escapes literal; partial streaming headers and tasks never become executable', () => {
  const citation = ':codex-file-citation{path="/tmp/a.pdf" purpose="output"}';
  assert.equal(directives('`' + citation + '`\n\n```text\n' + citation + '\n```\n\n\\' + citation).length, 0);
  assert.equal(directives('::unregistered{path="/tmp/a.pdf"}').length, 0);
  const [partial] = directives(':codex-file-citation{path="/tmp/a');
  assert.equal(partial!.complete, false);
  assert.equal(citationFile(partial!.attributes, '/tmp'), undefined);
  const [task] = directives(':::task-stub{title="Follow up"}\nPartial prompt');
  assert.equal(task!.complete, false);
  assert.equal(task!.text, 'Partial prompt');
});

test('All pinned Codex directive names are recognized, including metadata that must be hidden', () => {
  const names = ['codex-file-citation', 'codex-inline-vis', 'artifact-template', 'task-stub', 'page-preview', 'github-details', ...hiddenMessageDirectives];
  assert.equal(names.length, 19);
  for (const name of names) {
    const text = name === 'task-stub' || name === 'github-details' ? ':::' + name + '{}\nbody\n:::' : '::' + name + '{}';
    assert.equal(directives(text)[0]?.name, name, name);
    if (hiddenMessageDirectives.has(name)) assert.equal(directives('::' + name + '\n\nAfter')[0]?.complete, true, name);
  }
});

test('Code citations and Markdown locations preserve line ranges on any explicit file', () => {
  const [legacy] = directives('See 【/tmp/project/main.ts†L2-L4】.');
  assert.deepEqual(citationFile(legacy!.attributes, '/tmp/project'), { path: '/tmp/project/main.ts', name: 'main.ts', preview: 'text', line: 2, endLine: 4 });
  for (const href of ['main.ts#L2-L4', 'main.ts:2-4']) assert.equal(fileFromLink(href, '/tmp/project')?.endLine, 4);
  assert.equal(fileFromLink('/tmp/report.zip', '')?.preview, null);
  assert.equal(fileFromLink('relative.txt', ''), undefined);
  assert.equal(citationFile({ path: '/tmp/main.ts', lineRangeStart: '3', lineRangeEnd: '2' }, '')?.endLine, undefined);
});

test('Artifact citations retain document pages, slide objects and workbook ranges for the native panels', () => {
  const file = (attributes: Record<string, string>) => citationFile({ path: '/tmp/report.pdf', ...attributes }, '');
  assert.deepEqual(file({ artifact_kind: 'document', page_number: '2' })?.artifact?.target, { artifactKind: 'document', pageNumber: 2 });
  assert.deepEqual(file({ artifact_kind: 'presentation', slide_number: '3', object_id: 'shape-1', label: 'Conclusion' })?.artifact,
    { target: { artifactKind: 'presentation', slideNumber: 3, objectId: 'shape-1' }, label: 'Conclusion' });
  assert.deepEqual(file({ artifact_kind: 'workbook', sheet: 'Costs', range: 'B2:D4' })?.artifact?.target,
    { artifactKind: 'workbook', sheet: 'Costs', range: 'B2:D4' });
  assert.deepEqual(file({ artifact_kind: 'workbook', sheet: 'Costs', object_id: 'chart-1', object_kind: 'chart' })?.artifact?.target,
    { artifactKind: 'workbook', sheet: 'Costs', objectId: 'chart-1', objectKind: 'chart' });
  for (const page_number of ['-1', '0', 'NaN', '2.5']) assert.equal(file({ artifact_kind: 'document', page_number })?.artifact, undefined);
  assert.equal(file({ artifact_kind: 'presentation' })?.artifact, undefined);
});

test('Outputs collect complete native outputs with shared parsing and retain workspace, source and code boundaries', () => {
  const cwd = '/tmp/project';
  const text = [
    ':codex-file-citation{path="/tmp/project/a #1.docx" purpose="output"}',
    ':codex-file-citation{path="/tmp/project/source.pdf" purpose="source"}',
    ':codex-file-citation{path="/tmp/project2/outside.pdf" purpose="output"}',
    ':codex-file-citation{path="/tmp/project/../escape.pdf" purpose="output"}',
    '`' + ':codex-file-citation{path="/tmp/project/code.pdf" purpose="output"}' + '`',
    '\\:codex-file-citation{path="/tmp/project/escaped.pdf" purpose="output"}',
    '[$template](/tmp/project/template/SKILL.md)',
    '[Source code](/tmp/project/main.ts)',
    ':codex-file-citation{path="/tmp/project/unfinished.pdf" purpose="output"',
  ].join('\n\n');
  const result = linkedWorkspaceOutputs([fixtureTurn('done', [agentItem('done', text)])], cwd);
  assert.deepEqual(result.map(file => file.path), ['/tmp/project/a #1.docx']);
  assert.equal(linkedWorkspaceOutputs([fixtureTurn('pending', [agentItem('pending', text)], 'inProgress')], cwd).length, 0);
});

test('Special mentions preserve native protocols, selected host, safe URLs and resource identifiers', () => {
  for (const prefix of ['agent://', 'subagent://', 'thread://', 'codex://threads/']) {
    assert.deepEqual(messageLinkTarget(prefix + 'abc-123?hostId=ssh%3Afixture'), { kind: 'thread', id: 'abc-123', hostId: 'ssh:fixture' });
  }
  assert.deepEqual(messageLinkTarget('plugin://documents@openai-primary-runtime'), { kind: 'plugin', id: 'documents@openai-primary-runtime' });
  assert.deepEqual(messageLinkTarget('app://connector_fixture'), { kind: 'app', id: 'connector_fixture' });
  assert.deepEqual(messageLinkTarget('chatgpt-conversation://fixture-123'), { kind: 'external', href: 'https://chatgpt.com/c/fixture-123' });
  assert.deepEqual(messageLinkTarget('page://page-123#block-2'), { kind: 'page', href: 'https://chatgpt.com/space/page-123#block-2' });
  assert.deepEqual(messageLinkTarget('mcp-resource://server/file%3A%2F%2F%2Freport.txt'), { kind: 'mcp-resource', server: 'server', uri: 'file:///report.txt' });
  assert.deepEqual(messageLinkTarget('/tmp/skill/SKILL.md', '$example'), { kind: 'skill', path: '/tmp/skill/SKILL.md' });
  assert.deepEqual(messageLinkTarget('sites-project://site-123'), { kind: 'site', id: 'site-123' });
  assert.equal(messageLinkTarget('browser-skill:internal')?.kind, 'hidden');
  assert.equal(messageLinkTarget('plugin://browser@openai-bundled?mention=tab-v1&browserId=iab&tabId=1&title=Tab&url=https%3A%2F%2Fexample.test')?.kind, 'browser-tab');
  for (const href of ['javascript:alert(1)', 'app://bad/id', 'thread://abc?hostId=bad%2Fhost', 'mcp-resource://bad/%', 'plugin://browser?mention=tab-v1&url=javascript%3Aalert(1)']) {
    assert.equal(messageLinkTarget(href), undefined, href);
  }
});
