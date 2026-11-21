import { isMap, parseDocument, stringify } from 'yaml';

type Frontmatter = { fields: { key: string; value: string }[]; raw: string; invalid: boolean };

/** Frontmatter belongs to files, not conversation Markdown or later thematic breaks. */
export function splitMarkdownFrontmatter(text: string): { body: string; metadata?: Frontmatter } {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!opening) return { body: text };
  const rest = text.slice(opening[0].length);
  const closing = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return { body: text };
  const raw = rest.slice(0, closing.index);
  const body = rest.slice(closing.index + closing[0].length);
  try {
    const document = parseDocument(raw, { schema: 'core', prettyErrors: false, uniqueKeys: true });
    if (document.errors.length || document.warnings.length || (document.contents && !isMap(document.contents))) throw new Error('Invalid metadata');
    const values = document.toJS({ mapAsMap: true, maxAliasCount: 50 }) as Map<unknown, unknown> | null;
    const fields = values ? [...values].map(([key, value]) => ({
      key: typeof key === 'string' ? key : stringify(key, { lineWidth: 0 }).trimEnd(),
      value: typeof value === 'string' ? value : stringify(value, { lineWidth: 0 }).trimEnd(),
    })) : [];
    return { body, metadata: { fields, raw, invalid: false } };
  } catch {
    return { body, metadata: { fields: [], raw, invalid: true } };
  }
}
