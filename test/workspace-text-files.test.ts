import assert from 'node:assert/strict';
import test from 'node:test';
import { fileType, textFileLanguage } from '../src/workspace/file-type.ts';
import { outputPreview } from '../src/workspace/output-types.ts';
import { findTextMatches, sourceLine } from '../src/workspace/text-file-model.ts';

test('Workspace, attachment and output dispatch agree on tabular, notebook and conventional source files', () => {
  for (const name of ['data.CSV', 'data.tsv', 'book.XLSM']) {
    assert.equal(outputPreview(name), 'office', name);
    assert.equal(fileType(name), 'spreadsheet', name);
  }
  assert.equal(outputPreview('research.ipynb'), 'notebook');
  assert.equal(fileType('research.ipynb'), 'notebook');
  for (const name of ['Dockerfile', 'Dockerfile.dev', 'Makefile', 'events.jsonl', '.env.test', 'document.tex']) {
    assert.equal(outputPreview(name), 'text', name);
  }
  assert.equal(textFileLanguage('Dockerfile.dev'), 'dockerfile');
  assert.equal(textFileLanguage('events.jsonl'), 'json');
  assert.equal(textFileLanguage('document.tex'), 'latex');
  assert.equal(outputPreview('archive.zip'), null);
});

test('Find in file treats syntax literally, preserves repeated positions and finds matches beyond the initial rendered page', () => {
  const lines = ['const x = "a.b"; // A.B', ...Array.from({ length: 1500 }, () => ''), 'a.b'];
  assert.deepEqual(findTextMatches(lines, 'a.b'), [
    { line: 1, column: 11, length: 3 }, { line: 1, column: 20, length: 3 }, { line: 1502, column: 0, length: 3 },
  ]);
  assert.deepEqual(findTextMatches(lines, ''), []);
  assert.deepEqual(findTextMatches(lines, '[a-z]'), []);
});

test('Source location clamps to file bounds and rejects invalid locations', () => {
  assert.equal(sourceLine(1502, 1502), 1502);
  assert.equal(sourceLine('9999', 30), 30);
  assert.equal(sourceLine('5.8', 30), 5);
  for (const value of ['-1', '0', 'invalid', 'Infinity', '']) assert.equal(sourceLine(value, 30), undefined);
});
