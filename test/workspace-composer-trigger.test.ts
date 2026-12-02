import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerTrigger } from '../src/workspace/composer-trigger.ts';

test('composer markers work at the caret after text and Unicode punctuation', () => {
  assert.deepEqual(composerTrigger('$review-code'), { source: 'dollar', query: 'review-code', from: 0 });
  assert.deepEqual(composerTrigger('请检查 @src/main.ts'), { source: 'mention', query: 'src/main.ts', from: 4 });
  assert.deepEqual(composerTrigger('用（$写作'), { source: 'dollar', query: '写作', from: 2 });
  assert.deepEqual(composerTrigger('/compact'), { source: 'slash', query: 'compact', from: 0 });
  assert.deepEqual(composerTrigger('@documents@market'), { source: 'mention', query: 'documents@market', from: 0 });
});

test('email addresses, URLs, escaped markers and ordinary absolute paths stay literal', () => {
  for (const value of ['person@example.com', 'https://example.com', '/tmp/path/file.txt', 'word$skill', '\\@file', '$foo/bar', '@file ']) {
    assert.equal(composerTrigger(value), undefined, value);
  }
});
