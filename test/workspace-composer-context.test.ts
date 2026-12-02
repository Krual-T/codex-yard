import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  droppedComposerReference, quoteFileSelection, readComposerWebReferences, readDroppedComposerReference,
  registerComposerWebReference, subscribeComposerWebReferences,
} from '../src/workspace/composer-context-model.ts';

test('file tree references retain host and directory meaning without becoming uploads', () => {
  const file = { kind: 'file' as const, label: 'notes [draft].md', path: '/repo/notes [draft].md', hostId: 'local' };
  assert.deepEqual(readDroppedComposerReference(droppedComposerReference(file, 'local'), 'local'), file);
  const directory = { kind: 'directory' as const, label: 'src', path: '/repo/src/', hostId: 'remote-1' };
  assert.deepEqual(readDroppedComposerReference(droppedComposerReference(directory, 'remote-1'), 'remote-1'), directory);
  assert.equal(readDroppedComposerReference(droppedComposerReference(file, 'local'), 'remote-1'), undefined);
  assert.equal(readDroppedComposerReference(droppedComposerReference({ ...file, hostId: 'remote-1' }, 'local'), 'local'), undefined);
  for (const serialized of ['invalid', 'null', '[]', '{}', '{"hostId":"local","reference":{"kind":"file","label":"x","path":"https://example.com"}}']) {
    assert.equal(readDroppedComposerReference(serialized, 'local'), undefined);
  }
});

test('open webpage candidates stay in their host and chat and survive duplicate tabs closing', () => {
  const first = { kind: 'web' as const, label: 'Example', path: 'https://example.com/' };
  const second = { kind: 'web' as const, label: 'Docs', path: 'https://docs.example.com/' };
  let changes = 0;
  const unsubscribe = subscribeComposerWebReferences('local', 'context-test', () => changes++);
  const stopFirst = registerComposerWebReference('local', 'context-test', 'tab-one', first);
  assert.deepEqual(readComposerWebReferences('local', 'context-test'), [first]);
  assert.deepEqual(readComposerWebReferences('remote', 'context-test'), []);
  assert.deepEqual(readComposerWebReferences('local', 'other-chat'), []);
  const stopDuplicate = registerComposerWebReference('local', 'context-test', 'tab-duplicate', first);
  assert.equal(changes, 1);
  stopFirst();
  assert.deepEqual(readComposerWebReferences('local', 'context-test'), [first]);
  const stopSecond = registerComposerWebReference('local', 'context-test', 'tab-one', second);
  assert.deepEqual(readComposerWebReferences('local', 'context-test'), [first, second]);
  stopDuplicate();
  assert.deepEqual(readComposerWebReferences('local', 'context-test'), [second]);
  stopSecond();
  assert.deepEqual(readComposerWebReferences('local', 'context-test'), []);
  assert.equal(changes, 4);
  unsubscribe();
});

test('an obsolete browser registration cannot release its newer URL', () => {
  const old = { kind: 'web' as const, label: 'Old', path: 'https://example.com/old' };
  const current = { kind: 'web' as const, label: 'Current', path: 'https://example.com/current' };
  const releaseOld = registerComposerWebReference('local', 'navigation-test', 'tab', old);
  const releaseCurrent = registerComposerWebReference('local', 'navigation-test', 'tab', current);
  releaseOld();
  assert.deepEqual(readComposerWebReferences('local', 'navigation-test'), [current]);
  releaseCurrent();
  assert.deepEqual(readComposerWebReferences('local', 'navigation-test'), []);
});

test('selection quotes preserve blank lines and explicit source line numbers', () => {
  assert.equal(quoteFileSelection({ text: 'first\n\nlast', startLine: 7, endLine: 9 }), 'Lines 7–9:\n\n> first\n> \n> last');
  assert.equal(quoteFileSelection({ text: 'single', startLine: 3, endLine: 3 }), 'Line 3:\n\n> single');
});
