import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createDictationBuffer } from '../src/workspace/dictation-buffer.ts';
import { appendDictatedText } from '../src/workspace/dictation-session.ts';

const editor = () => ({ dom: new EventTarget(), composing: false, isDestroyed: false });

test('final speech during IME is appended after the typed text commits, with segment order preserved', async () => {
  const view = editor();
  let draft = '原有草稿', insertions = 0;
  const buffer = createDictationBuffer(view, text => { draft = appendDictatedText(draft, text); insertions++; });
  view.composing = true;
  buffer.append('第一段'); buffer.append('第二段');
  assert.equal(draft, '原有草稿');
  assert.equal(insertions, 0);
  // The editor processes the final DOM mutation after compositionend's handlers.
  view.composing = false;
  view.dom.dispatchEvent(new Event('compositionend'));
  queueMicrotask(() => { draft += '输入法提交'; });
  assert.equal(insertions, 0);
  await delay(10);
  assert.equal(draft, '原有草稿输入法提交第一段第二段');
  assert.equal(insertions, 1);
  buffer.append('即时听写');
  assert.equal(draft, '原有草稿输入法提交第一段第二段即时听写');
  buffer.dispose();
});

test('speech arriving within compositionend waits for DOM commit, and a new composition keeps it queued', async () => {
  const view = editor(), inserted: string[] = [];
  const buffer = createDictationBuffer(view, text => inserted.push(text));
  view.dom.dispatchEvent(new Event('compositionend'));
  buffer.append('First sentence.');
  view.composing = true;
  await delay(10);
  assert.equal(inserted.length, 0);
  buffer.append('Second sentence.');
  view.composing = false;
  view.dom.dispatchEvent(new Event('compositionend'));
  await delay(10);
  assert.deepEqual(inserted, ['First sentence. Second sentence.']);
  buffer.dispose();
});

test('disposing for a scope or host change drops queued text and scheduled flushes before a new owner starts', async () => {
  const previous = editor(), next = editor(), inserted: string[] = [];
  const oldBuffer = createDictationBuffer(previous, text => inserted.push('old:' + text));
  previous.composing = true;
  oldBuffer.append('previous conversation');
  previous.composing = false;
  previous.dom.dispatchEvent(new Event('compositionend'));
  oldBuffer.dispose();
  const current = createDictationBuffer(next, text => inserted.push('new:' + text));
  oldBuffer.append('late recognition');
  previous.dom.dispatchEvent(new Event('compositionend'));
  current.append('current conversation');
  await delay(10);
  assert.deepEqual(inserted, ['new:current conversation']);
  current.dispose();
});

test('a destroyed editor cannot receive immediate or deferred speech', async () => {
  const view = editor(), inserted: string[] = [];
  const buffer = createDictationBuffer(view, text => inserted.push(text));
  view.composing = true;
  buffer.append('queued text');
  view.composing = false;
  view.dom.dispatchEvent(new Event('compositionend'));
  view.isDestroyed = true;
  buffer.append('late text');
  await delay(10);
  assert.equal(inserted.length, 0);
  buffer.dispose();
});
