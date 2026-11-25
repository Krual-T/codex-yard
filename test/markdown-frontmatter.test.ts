import assert from 'node:assert/strict';
import test from 'node:test';
import { splitMarkdownFrontmatter } from '../src/workspace/markdown-frontmatter.ts';

test('File frontmatter separates YAML mappings from Markdown with nested and multiline values intact', () => {
  const { body, metadata } = splitMarkdownFrontmatter('---\ntitle: "A: report"\ntags: [one, two]\ndraft: false\n'
    + 'author:\n  name: Ada\nsummary: |\n  First line\n  Second line\n---\n# Body\n\n---\n');
  assert.equal(body, '# Body\n\n---\n');
  assert.equal(metadata?.invalid, false);
  assert.deepEqual(metadata?.fields, [
    { key: 'title', value: 'A: report' }, { key: 'tags', value: ['one', 'two'] },
    { key: 'draft', value: false }, { key: 'author', value: new Map([['name', 'Ada']]) },
    { key: 'summary', value: 'First line\nSecond line\n' },
  ]);
  assert.equal(splitMarkdownFrontmatter('\uFEFF---\r\ntitle: CRLF\r\n...\r\n# Body').body, '# Body');
  assert.deepEqual(splitMarkdownFrontmatter('---\n---\n# Empty').metadata?.fields, []);
});

test('Ordinary Markdown and incomplete headers keep all source content', () => {
  for (const body of ['# Body\n\n---\ntitle: paragraph\n---', '```yaml\n---\ntitle: code\n---\n```',
    '---\ntitle: incomplete', '\n---\ntitle: after blank\n---']) {
    assert.deepEqual(splitMarkdownFrontmatter(body), { body });
  }
});

test('Invalid, duplicate or non-mapping metadata remains readable alongside its body', () => {
  for (const raw of ['title: [broken\n', 'title: one\ntitle: two\n', '- a\n- b\n',
    'title: !unsupported content\n', 'title: *missing\n']) {
    const result = splitMarkdownFrontmatter('---\n' + raw + '---\n# Body');
    assert.equal(result.body, '# Body');
    assert.deepEqual(result.metadata, { fields: [], raw, invalid: true });
  }
});
