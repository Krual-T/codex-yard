import type { Token, Tokens } from 'marked';
import { splitMarkdownFrontmatter } from './markdown-frontmatter.ts';
import { lexMarkdownFile } from './output-files.ts';

export type MarkdownFileRequest = { url: string; prefix: boolean } | { page: number };
export type MarkdownFileResponse = { pages: Token[][]; more: boolean; partial: boolean; replace?: boolean;
  metadata?: ReturnType<typeof splitMarkdownFrontmatter>['metadata']; error?: string };

function* blocks(tokens: Token[]): Generator<Token> {
  for (const token of tokens) {
    if (token.type === 'space' || token.type === 'def') continue;
    if (token.type === 'list' && (token as Tokens.List).items.length > 100) {
      const list = token as Tokens.List;
      for (let offset = 0; offset < list.items.length; offset += 100) {
        const items = list.items.slice(offset, offset + 100);
        yield { ...list, raw: items.map(item => item.raw).join(''), items,
          start: typeof list.start === 'number' ? list.start + offset : list.start };
      }
    } else if (token.type === 'table' && (token as Tokens.Table).rows.length > 100) {
      const table = token as Tokens.Table;
      for (let offset = 0; offset < table.rows.length; offset += 100) {
        const rows = table.rows.slice(offset, offset + 100);
        yield { ...table, raw: rows.map(row => row.map(cell => cell.text).join('|')).join('\n'), rows };
      }
    } else yield token;
  }
}

function paginate(tokens: Token[]) {
  const pages: Token[][] = [[]];
  let weight = 0;
  for (const block of blocks(tokens)) {
    const size = block.raw.length + (block.type === 'table' ? (block as Tokens.Table).rows.length * 128
      : block.type === 'list' ? (block as Tokens.List).items.length * 128 : 128);
    if (weight > 0 && weight + size > 24 * 1024) { pages.push([]); weight = 0; }
    pages.at(-1)!.push(block); weight += size;
  }
  return pages;
}

const worker = self as unknown as { onmessage(event: MessageEvent<MarkdownFileRequest>): void; postMessage(value: MarkdownFileResponse): void };
let pages: Token[][] = [];
worker.onmessage = async ({ data }) => {
  try {
    if ('page' in data) {
      worker.postMessage({ pages: pages.slice(data.page, data.page + 1), partial: false, more: data.page + 1 < pages.length });
      return;
    }
    const response = await fetch(data.url, { headers: data.prefix ? { Range: 'bytes=0-65535' } : {} });
    if (!response.ok) throw new Error(response.status === 413 ? 'File is too large for preview.' : 'Preview unavailable.');
    const partial = response.status === 206;
    const buffer = await response.arrayBuffer();
    let text = new TextDecoder().decode(buffer, { stream: partial });
    if (partial && text.includes('\n')) text = text.slice(0, text.lastIndexOf('\n') + 1);
    const { body, metadata } = splitMarkdownFrontmatter(text);
    pages = paginate(lexMarkdownFile(body));
    const count = data.prefix ? 1 : 2;
    worker.postMessage({ pages: pages.slice(0, count), more: partial || pages.length > count, partial, metadata, replace: true });
  } catch (error) {
    worker.postMessage({ pages: [], more: false, partial: false, error: error instanceof Error ? error.message : 'Preview unavailable.' });
  }
};
