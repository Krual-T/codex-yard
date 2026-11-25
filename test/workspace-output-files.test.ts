import assert from 'node:assert/strict';
import test from 'node:test';
import { latestReasoningHeading, lexMessage, linkedWorkspaceOutputs } from '../src/workspace/output-files.ts';
import { attachmentOutput, outputFromLink } from '../src/workspace/output-types.ts';
import { fixtureTurn } from './fake-codex.ts';
import { walkTokens, type Tokens } from 'marked';

test('Superscripts render safe inline tags and caret notation without changing code, math or escaped text', () => {
  const tokens = lexMessage('X<sup>**2** &amp; 3</sup>, Y^4^, [note^5^](https://example.test)\n\n'
    + String.raw`\^literal^, ^^literal^^, ^two words^, <sup class="unsafe">6</sup>, <sup>unclosed` + '\n\n'
    + '`<sup>7</sup> x^8^`\n\n```text\nx^9^\n```\n\n$x^{10}$');
  const superscripts: Tokens.Generic[] = [];
  walkTokens(tokens, token => { if (token.type === 'sup') superscripts.push(token as Tokens.Generic); });
  assert.deepEqual(superscripts.map(token => token.raw), ['<sup>**2** &amp; 3</sup>', '^4^', '^5^']);
  assert.equal(superscripts[0]!.tokens![0]!.type, 'strong');
  assert.equal((tokens.find(token => token.type === 'code') as Tokens.Code).text, 'x^9^');
  assert.equal((tokens.at(-1) as Tokens.Paragraph).tokens[0]!.type, 'math');
  assert.equal((lexMessage('<SUP>2</SUP>')[0] as Tokens.Paragraph).tokens[0]!.type, 'sup');
});

test('Message math survives Markdown escaping while code and monetary amounts remain literal', () => {
  const tokens = lexMessage([String.raw`\(x^2\)`, String.raw`\[\frac{1}{2}\]`, '$$x+y$$',
    'The prices are $5 and $10.', '`$literal$`', '```tex\n$x$\n```'].join('\n\n'));
  assert.deepEqual(tokens.filter(token => token.type === 'math').map(token => [(token as Tokens.Generic).text, (token as Tokens.Generic).display]),
    [[String.raw`\frac{1}{2}`, true], ['x+y', true]]);
  const paragraph = tokens[0] as Tokens.Paragraph;
  assert.equal(paragraph.tokens[0]!.type, 'math');
  assert.equal((paragraph.tokens[0] as Tokens.Generic).text, 'x^2');
  assert.equal((tokens.find(token => token.type === 'code') as Tokens.Code).text, '$x$');
  const prices = tokens.find(token => token.type === 'paragraph' && token.raw.startsWith('The prices')) as Tokens.Paragraph;
  assert.deepEqual(prices.tokens!.map(token => token.type), ['text']);
});

test('Attachments select the same document preview as workspace files', () => {
  for (const [name, preview] of [['page.html', 'html'], ['report.markdown', 'text'], ['plot.svg', 'image'],
    ['report.DOCX', 'office'], ['data.xlsx', 'office'], ['slides.pptx', 'office'], ['paper.pdf', 'pdf'], ['archive.zip', null]] as const) {
    assert.equal(attachmentOutput({ name, path: '/tmp/' + name, image: false }).preview, preview);
  }
});

test('Explicit file links open temporary images on the selected host and reject unsupported URLs', () => {
  const cwd = '/home/fixture/project';
  const path = '/tmp/review/image #1%.jpeg';
  for (const href of ['/tmp/review/image%20%231%25.jpeg', 'file:///tmp/review/image%20%231%25.jpeg', 'sandbox:/tmp/review/image%20%231%25.jpeg']) {
    assert.deepEqual(outputFromLink(href, cwd), { path, name: 'image #1%.jpeg', preview: 'image' });
  }
  assert.equal(outputFromLink('../figure.png', cwd)?.path, '/home/fixture/figure.png');
  for (const href of ['https://example.test/image.png', 'file://other-host/tmp/image.png',
    '/tmp/image%2Fhidden.png', '/tmp/image%5Chidden.png', '/tmp/image%00.png', 'javascript:alert(1)', '/tmp/secret.env']) {
    assert.equal(outputFromLink(href, cwd), undefined, href);
  }
});

test('Visualization references render only after a complete, valid standalone block arrives', () => {
  const reference = 'visualize{"path":"/tmp/a chart.html","mode":"wide"}';
  const tokens = lexMessage('Before\n\n' + reference + '\n\nAfter');
  const visualization = tokens.find(token => token.type === 'visualization') as Tokens.Generic;
  assert.equal(visualization.path, '/tmp/a chart.html');
  assert.equal(visualization.wide, true);
  assert.equal(tokens.filter(token => token.type === 'paragraph').length, 2);
  for (const text of [reference.slice(0, -1), 'visualize{"path":"../outside.html"}',
    'visualize{"path":"https://example.test/a.html"}', 'visualize{"path":"/tmp/a.js"}',
    'visualizenot JSON', '`' + reference + '`', '```text\n' + reference + '\n```']) {
    assert.equal(lexMessage(text).some(token => token.type === 'visualization'), false, text);
  }
});

test('Public reasoning captions match the pinned Markdown and comment cases', () => {
  const cases = [
    ['**Checking', '**Checking'],
    ['**Checking the fixture**', 'Checking the fixture'],
    ['**Heading**\n\nFirst public paragraph with `code` and [a link](https://example.test).', 'First public paragraph with code and a link.'],
    ['**Heading**\n\nFirst public paragraph.\n\n<!-- hidden comment -->', 'First public paragraph.'],
    ['**Heading**\n\nFirst public paragraph.\n\n**Inspecting the next state**\n\nSecond public paragraph.', 'Second public paragraph.'],
    ['<!-- hidden comment -->\n\n<!', null],
    ['**Inspect &amp; compare**', 'Inspect & compare'],
    ['`a &amp; b`', 'a &amp; b'],
  ] as const;
  for (const [summary, heading] of cases) assert.equal(latestReasoningHeading(summary), heading, summary);
});

test('Outputs only discover completed assistant links inside the thread workspace', () => {
  const cwd = '/tmp/yard workspace';
  const files = linkedWorkspaceOutputs([
    fixtureTurn('pending', [{ id: 'pending-answer', type: 'agentMessage', text: '[pending](./pending.txt)' }], 'inProgress'),
    fixtureTurn('done', [
      { id: 'user', type: 'userMessage', text: '[user](./user.txt)' },
      { id: 'answer', type: 'agentMessage', text: [
        '[report](<./A report.html>)',
        '[duplicate](file:///tmp/yard%20workspace/A%20report.html#info)',
        '[escape](../outside.pdf)',
        '[encoded escape](./%2e%2e/outside.pdf)',
        '[encoded separator](./a%2fb.txt)',
        '[adjacent](file:///tmp/yard%20workspace2/other.pdf)',
        '[remote](https://example.com/in-workspace.pdf)',
        '[remote filesystem](file://example.com/tmp/yard%20workspace/file.pdf)',
        '[not a preview](./secret.env)',
        '~~~',
        '[code](./code.txt)',
        '~~~',
        '![image][picture]',
        '[sheet][data]',
        '',
        '[picture]: ./image.png',
        '[data]: ./sheet.xlsx',
      ].join('\n') },
    ]),
  ], cwd);
  assert.deepEqual(files, [
    { path: cwd + '/A report.html', name: 'A report.html', preview: 'html' },
    { path: cwd + '/image.png', name: 'image.png', preview: 'image' },
    { path: cwd + '/sheet.xlsx', name: 'sheet.xlsx', preview: 'office' },
  ]);
});
