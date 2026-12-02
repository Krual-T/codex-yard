import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightCode } from '../src/workspace/code-highlighter.ts';

test('standalone highlighter retains supported languages and aliases', () => {
  assert.match(highlightCode('const answer = 42;', ' TS ').html, /hljs-keyword">const<.*hljs-number">42</);
  assert.match(highlightCode('const answer = 42;', 'recharts').html, /hljs-keyword">const</);
  assert.match(highlightCode('function get-answer {}', 'powershell').html, /hljs-keyword">function</);
  assert.match(highlightCode('@if (ready) { return 42; }', 'tsrx').html, /hljs-keyword">@if</);
  assert.deepEqual(highlightCode('test', 'not-a-language'), { language: 'plaintext', html: '' });
});

test('code markup is preserved as escaped syntax tokens', () => {
  const { html } = highlightCode('<config active="true">x</config>', 'xml');
  assert.match(html, /&lt;/);
  assert.doesNotMatch(html, /<\/?config\b/);
});
