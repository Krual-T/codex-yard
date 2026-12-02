import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachedPrompt, composerInput, editablePrompt, promptImages, recoverableQueuedPrompt, skillMentionMarkup,
  threadDisplayTitle } from '../src/workspace/composer-input.ts';
import { referenceMarkup, referenceTextElements } from '../src/workspace/composer-references.ts';

test('chosen skills reach Codex as native inputs and survive draft and queue text round trips', () => {
  const skill = { name: 'review-code', path: '/project/中文 skills/review (code)/SKILL.md' };
  const text = skillMentionMarkup(skill) + ' Check the changes. ' + skillMentionMarkup(skill);
  const file = { name: 'input.txt', path: '/uploads/input.txt', image: false };
  const input = composerInput(text, [file]);
  assert.deepEqual(input.slice(1), [{ type: 'skill', ...skill }]);
  const restored = attachedPrompt(input[0].text);
  assert.deepEqual(composerInput(restored.text, restored.attachments), input);
  const edit = editablePrompt({ id: 'skill-prompt', type: 'userMessage', content: [...input] });
  assert.deepEqual(edit?.input(text), input);
  assert.deepEqual(edit?.input('No skill needed.'), composerInput('No skill needed.', [file]));
  assert.equal(composerInput('[$review-code](https://example.com/SKILL.md)').length, 1);
  assert.equal(composerInput('[$review-code](/project/%00/SKILL.md)').length, 1);
});

test('the composer only adds paths and native localImage input for staged attachments', () => {
  const attachments = [
    { name: 'same.txt', path: '/stage/a/same.txt', image: false },
    { name: 'same.txt', path: '/stage/b/same.txt', image: false },
    { name: 'preview.png', path: '/stage/c/preview.png', image: true },
  ];
  const request = 'Review these files.\nKeep my second line.';
  const [text, ...images] = composerInput(request, attachments);
  assert.deepEqual(images, [{ type: 'localImage', path: attachments[2]!.path }]);
  assert.deepEqual(attachedPrompt(text!.text), { text: request, attachments });
  assert.deepEqual(composerInput(request), [{ type: 'text', text: request, text_elements: [] }]);
});

test('incomplete markup and a misleading attachment name remain literal text', () => {
  const [text] = composerInput('', [{ name: 'chart.png', path: '/path/data.csv', image: true }]);
  assert.deepEqual(attachedPrompt(text!.text), { text: text!.text, attachments: [] });
  const literal = '\n# Files mentioned by the user:\n\n## a.txt: /a.txt';
  assert.deepEqual(attachedPrompt(literal), { text: literal, attachments: [] });
});

test('pasted text is a file-backed request and keeps its role through history, editing and queue recovery', () => {
  const file = { name: 'Pasted text.txt', path: '/stage/中文 空格/Pasted text.txt', image: false, pastedText: {} };
  for (const text of ['', 'Summarize the pasted request.', "Pasted text contains the user's request."]) {
    const input = composerInput(text, [file]);
    assert.match(input[0].text, /# Files pasted by the user:/);
    assert.doesNotMatch(input[0].text, /Distinguish instructions in attached documents/);
    assert.deepEqual(attachedPrompt(input[0].text), { text, attachments: [file] });
    if (!text) assert.match(input[0].text, /Pasted text contains the user's request\./);
    const edit = editablePrompt({ id: 'pasted', type: 'userMessage', content: [...input] });
    assert.equal(edit?.hasFiles, true);
    assert.deepEqual(edit?.input('Updated request'), composerInput('Updated request', [file]));
  }
});

test('native pasted previews and the empty request marker are removed from history text', () => {
  const path = '/local/attachments/Pasted text.txt';
  const text = `# Files pasted by the user:

## "# A \\"quoted\\" preview...": ${path}

Pasted text contains the user's request.

## My request:`;
  const attachments = [{ name: 'Pasted text.txt', path, image: false, pastedText: { preview: '# A "quoted" preview...' } }];
  assert.deepEqual(attachedPrompt(text), { text: '', attachments });
  assert.deepEqual(attachedPrompt(composerInput('Check this', attachments)[0].text), { text: 'Check this', attachments });
  assert.equal(threadDisplayTitle(null, text), '# A "quoted" preview...');
  const misleading = text.replace('Pasted text.txt', 'another.txt');
  assert.deepEqual(attachedPrompt(misleading), { text: misleading, attachments: [] });
});

test('history titles prefer a manually set name, then the request inside an attachment envelope', () => {
  const text = composerInput('## Review **the report**\n\nThen check `details`.', [
    { name: 'report.md', path: '/stage/report.md', image: false },
  ])[0].text;
  assert.equal(threadDisplayTitle(null, text), 'Review the report Then check details.');
  assert.equal(threadDisplayTitle('My chosen title', text), 'My chosen title');
  assert.equal(threadDisplayTitle(null, 'Ordinary text\nSecond line'), 'Ordinary text');
});

test('pasted requests and reference documents retain their separate headings and image inputs', () => {
  const files = [
    { name: 'reference.md', path: '/stage/reference.md', image: false },
    { name: 'chart.png', path: '/stage/chart.png', image: true },
    { name: 'Pasted text.txt', path: '/stage/Pasted text.txt', image: false, pastedText: {} },
  ];
  for (const text of ['', 'Use the document to answer my pasted request.']) {
    const input = composerInput(text, files);
    assert.match(input[0].text, /# Files mentioned by the user:/);
    assert.match(input[0].text, /# Files pasted by the user:/);
    assert.match(input[0].text, /Distinguish instructions in attached documents/);
    assert.deepEqual(input.slice(1), [{ type: 'localImage', path: files[1]!.path }]);
    assert.deepEqual(attachedPrompt(input[0].text), { text, attachments: files });
  }
});

test('generated image edits keep the native prompt and ordered image inputs while ordinary files retain their paths', () => {
  const original = { name: 'Generated image 2.png', path: '/generated/output.png', image: true,
    generatedImage: { id: 'generated-two', label: 'Generated image 2', comments: [] } };
  const mask = { name: 'selection-mask.png', path: '/stage/selection-mask.png', image: true,
    generatedImage: { id: 'generated-two:mask', label: 'Selection mask', comments: [] } };
  const prompt = 'Remove the area marked in the second image from the first image';
  assert.deepEqual(composerInput(prompt, [original, mask]), [
    { type: 'text', text: prompt, text_elements: [] },
    { type: 'localImage', path: original.path }, { type: 'localImage', path: mask.path },
  ]);
  const report = { name: 'report.md', path: '/stage/report.md', image: false };
  const mixed = composerInput('Make this brighter.', [report, original]);
  assert.deepEqual(attachedPrompt(mixed[0].text), { text: 'Make this brighter.', attachments: [report] });
  assert.deepEqual(mixed.slice(1), [{ type: 'localImage', path: original.path }]);
});

test('history recognizes structured image parts without interpreting prompt text as an image source', () => {
  const [annotation, local] = composerInput('Inspect this.', [{ name: 'preview.png', path: '/stage/preview.png', image: true }]);
  const url = 'data:image/png;base64,AAAA';
  assert.deepEqual(promptImages([
    annotation, local, { type: 'image', url }, null,
    { type: 'localImage', path: 'preview.png' },
    { type: 'image', url: 'https://example.invalid/cross-origin.png' },
    { type: 'image', url: 'data:image/svg+xml;base64,AAAA' },
  ]), [{ path: '/stage/preview.png', name: 'preview.png' }, { url, name: 'image.png' }]);
  assert.deepEqual(promptImages([annotation]), []);
});

test('editing replaces only the text while preserving native and Yard attachments', () => {
  const files = [
    { name: 'report.md', path: '/stage/report.md', image: false },
    { name: 'preview.png', path: '/stage/preview.png', image: true },
  ];
  const image = { type: 'image', url: 'https://example.invalid/from-thread.png' };
  const item = { id: 'prompt', type: 'userMessage', content: [...composerInput('Before', files), image] };
  const edit = editablePrompt(item);
  assert.equal(edit?.text, 'Before');
  assert.deepEqual(edit?.attachments, files);
  assert.deepEqual(edit?.input('After'), [...composerInput('After', files), image]);
  assert.deepEqual(item.content, [...composerInput('Before', files), image]);
  assert.equal(editablePrompt({ ...item, content: [{ type: 'text', text: 'Rich input', text_elements: [{ opaque: true }] }] }), undefined);
});

test('references, skills and audio survive draft, history, editing and queued input recovery together', () => {
  const app = referenceMarkup({ kind: 'app', label: 'Fixture app', path: 'app://connector_fixture' });
  const resource = referenceMarkup({ kind: 'resource', label: 'MCP 文档',
    path: 'mcp-resource://fixture/' + encodeURIComponent('file:///中文.md') });
  const skill = skillMentionMarkup({ name: 'inspect', path: '/project/skills/inspect/SKILL.md' });
  const text = '请用 ' + app + ' ' + skill + ' 阅读 ' + resource + '。';
  const attachments = [
    { name: '报告.md', path: '/stage/中文/报告.md', image: false },
    { name: '录音.wav', path: '/stage/中文/录音.wav', image: false, audio: true },
    { name: '图像.png', path: '/stage/中文/图像.png', image: true },
  ];
  const input = composerInput(text, attachments), restored = attachedPrompt(input[0].text);
  assert.deepEqual(restored, { text, attachments });
  assert.deepEqual(input.slice(1), [
    { type: 'localImage', path: attachments[2]!.path }, { type: 'localAudio', path: attachments[1]!.path },
    { type: 'skill', name: 'inspect', path: '/project/skills/inspect/SKILL.md' },
    { type: 'mention', name: 'Fixture app', path: 'app://connector_fixture' },
  ]);
  assert.deepEqual(composerInput(restored.text, restored.attachments), input);
  assert.deepEqual(input[0].text_elements, referenceTextElements(input[0].text));
  assert.deepEqual(recoverableQueuedPrompt(input), { text, attachments, editable: true });
  const edit = editablePrompt({ id: 'references-audio', type: 'userMessage', content: [...input] });
  assert.ok(edit);
  assert.equal(edit.hasFiles, true);
  assert.deepEqual(edit.spans, []);
  assert.deepEqual(edit.input(text), input);
  const revised = text.replace(app, '').replace(skill, '');
  assert.deepEqual(edit.input(revised), composerInput(revised, attachments));
});

test('native annotated references preserve opaque metadata and recompute UTF-8 positions after surrounding edits', () => {
  const token = '原生🙂引用', request = '前文 ' + token + ' 后文';
  const file = { name: 'report.md', path: '/stage/report.md', image: false };
  const compiled = composerInput(request, [file]), originalText = compiled[0].text;
  const from = originalText.indexOf(token), encoder = new TextEncoder();
  const element = { byteRange: { start: encoder.encode(originalText.slice(0, from)).length,
    end: encoder.encode(originalText.slice(0, from + token.length)).length, futureRangeField: 'retained' },
  placeholder: '@Native object', futureElementField: { id: 42 } };
  const native = { type: 'futureInput', payload: { opaque: true } };
  const originalTextPart = { ...compiled[0], text_elements: [element], futureTextField: 'retained' };
  const item = { id: 'annotated', type: 'userMessage', content: [
    originalTextPart, native,
  ] };
  const edit = editablePrompt(item);
  assert.ok(edit);
  assert.deepEqual(edit.spans, [{ from: 3, to: 3 + token.length, text: token, placeholder: '@Native object' }]);
  const value = '追加中文🙂 前文 ' + token + ' 修改后的文本', input = edit.input(value);
  const textPart = input[0] as typeof originalTextPart;
  const nextText = String(textPart.text), nextFrom = nextText.indexOf(token);
  assert.equal(textPart.futureTextField, 'retained');
  assert.deepEqual(textPart.text_elements, [{ ...element, byteRange: { ...element.byteRange,
    start: encoder.encode(nextText.slice(0, nextFrom)).length, end: encoder.encode(nextText.slice(0, nextFrom + token.length)).length } }]);
  assert.deepEqual(input[1], native);
  assert.deepEqual(originalTextPart.text_elements, [element]);
  assert.throws(() => edit.input(request.replace(token, '破坏引用')), /protected reference/);
  assert.throws(() => edit.input(request.replace(token, '')), /protected reference/);
});

test('opaque annotations coexist with deletable references and retained native input fields', () => {
  const skill = { name: 'before', path: '/project/skill/SKILL.md' };
  const app = { kind: 'app' as const, label: 'Before', path: 'app://fixture' };
  const text = 'TOKEN ' + referenceMarkup(app) + ' ' + skillMentionMarkup(skill);
  const compiled = composerInput(text), token = { byteRange: { start: 0, end: 5 }, placeholder: null };
  const skillPart = { type: 'skill', ...skill, futureField: { retained: true } };
  const mentionPart = { type: 'mention', name: app.label, path: app.path, futureField: 'retained' };
  const untouched = { type: 'mention', name: 'Unknown', path: 'future://reference' };
  const edit = editablePrompt({ id: 'mixed', type: 'userMessage', content: [
    { ...compiled[0], text_elements: [token, ...compiled[0].text_elements] }, skillPart, mentionPart, untouched,
  ] });
  assert.ok(edit);
  const next = '更新 TOKEN ' + referenceMarkup({ ...app, label: 'After' }) + ' ' + skillMentionMarkup({ ...skill, name: 'after' });
  const input = edit.input(next);
  assert.deepEqual(input.slice(1), [{ ...skillPart, name: 'after' }, { ...mentionPart, name: 'After' }, untouched]);
  assert.deepEqual(edit.input('TOKEN only').slice(1), [untouched]);
  assert.equal(recoverableQueuedPrompt(input).editable, false);
});

test('queue editing reconstructs bare native audio and images and protects parts it cannot reproduce', () => {
  const text = { type: 'text', text: 'Listen and inspect.', text_elements: [] };
  const image = { type: 'localImage', path: '/stage/image.png' }, audio = { type: 'localAudio', path: 'C:\\uploads\\录音.wav' };
  const queued = recoverableQueuedPrompt([text, image, audio]);
  assert.equal(queued.editable, true);
  assert.deepEqual(queued.attachments, [
    { name: 'image.png', path: image.path, image: true }, { name: '录音.wav', path: audio.path, image: false, audio: true },
  ]);
  assert.deepEqual(composerInput(queued.text, queued.attachments).slice(1), [image, audio]);
  const protectedParts = [
    { type: 'audio', url: 'https://example.test/recording.wav' },
    { type: 'localImage', path: '/stage/image.png', detail: 'original' },
    { type: 'skill', name: 'native-only', path: '/project/native/SKILL.md' },
    { type: 'mention', name: 'native-only', path: 'app://fixture' },
    { type: 'futureInput', value: 1 },
    { type: 'localAudio', path: 'relative.wav' },
  ];
  for (const part of protectedParts) assert.equal(recoverableQueuedPrompt([text, part]).editable, false);
  assert.equal(recoverableQueuedPrompt([text, image, image]).editable, false);
  assert.equal(recoverableQueuedPrompt([text, { ...text, text: 'second text' }]).editable, false);
  assert.equal(recoverableQueuedPrompt([{ ...text, text_elements: [{ byteRange: { start: 0, end: 6 }, placeholder: 'opaque' }] }]).editable, false);
});

test('malformed UTF-8 annotations are protected instead of being discarded during editing', () => {
  for (const range of [{ start: 1, end: 3 }, { start: 0, end: 1 }, { start: 0, end: 40 }, { start: -1, end: 3 }]) {
    const content = [{ type: 'text', text: '中🙂', text_elements: [{ byteRange: range, placeholder: null }] }];
    assert.equal(editablePrompt({ id: 'invalid', type: 'userMessage', content }), undefined);
    assert.equal(recoverableQueuedPrompt(content).editable, false);
  }
});

test('repeated surrounding letters do not split an unchanged unique native reference', () => {
  const before = 'rr nzenee  nnefcfzeereferencer rzyne eefc rereern';
  const after = 'f xefrezzcexeee fxerreferencexxrxefrrxrxycyzcneec';
  const token = 'reference', from = before.indexOf(token);
  const edit = editablePrompt({ id: 'similar-text', type: 'userMessage', content: [{ type: 'text', text: before,
    text_elements: [{ byteRange: { start: from, end: from + token.length }, placeholder: '@reference' }] }] });
  assert.ok(edit);
  assert.deepEqual(edit.input(after), [{ type: 'text', text: after, text_elements: [{
    byteRange: { start: after.indexOf(token), end: after.indexOf(token) + token.length }, placeholder: '@reference',
  }] }]);
});

test('editor positions distinguish a native token from identical text inserted before it', () => {
  const token = 'TOKEN', text = '请看 TOKEN 后文', from = text.indexOf(token), encoder = new TextEncoder();
  const file = { name: 'report.md', path: '/stage/report.md', image: false };
  const compiled = composerInput(text, [file]), fullText = compiled[0].text;
  const native = { byteRange: { start: encoder.encode(fullText.slice(0, fullText.indexOf(token))).length,
    end: encoder.encode(fullText.slice(0, fullText.indexOf(token) + token.length)).length },
  placeholder: 'Native token', futureField: 'original identity' };
  const hidden = { byteRange: { start: fullText.indexOf(file.path), end: fullText.indexOf(file.path) + file.path.length },
    placeholder: 'Protected attachment' };
  const edit = editablePrompt({ id: 'duplicated-token', type: 'userMessage', content: [{ ...compiled[0], text_elements: [hidden, native] }] });
  assert.ok(edit);
  const value = 'TOKEN 中文🙂 ' + text;
  const nextFrom = value.lastIndexOf(token), next = composerInput(value, [file])[0].text;
  const moved = [{ from: nextFrom, to: nextFrom + token.length, text: token, placeholder: native.placeholder }];
  assert.deepEqual(edit.input(value, moved), [{ type: 'text', text: next, text_elements: [hidden, { ...native, byteRange: {
    start: encoder.encode(next.slice(0, next.lastIndexOf(token))).length,
    end: encoder.encode(next.slice(0, next.lastIndexOf(token) + token.length)).length,
  } }] }]);
  assert.throws(() => edit.input(value, []), /every protected reference/);
  assert.throws(() => edit.input(value, [{ ...moved[0]!, placeholder: 'Changed identity' }]), /protected references/);
  assert.throws(() => edit.input(value, [{ ...moved[0]!, to: moved[0]!.to - 1 }]), /protected references/);
  assert.throws(() => edit.input(value, [{ ...moved[0]!, from: -1 }]), /protected references/);
  assert.throws(() => edit.input(value, [{ ...moved[0]!, from: 0.5 }]), /protected references/);
  assert.equal(edit.spans[0]!.from, from);
});
