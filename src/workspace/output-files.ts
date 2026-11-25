import { decodeHTML } from 'entities';
import { Lexer, Marked, walkTokens, type Token, type Tokens } from 'marked';
import type { TurnSummary } from '../../lib/codex-protocol.ts';
import { outputFromLink, type OutputFile } from './output-types.ts';
import { citationFile, legacyCitationExtension, messageDirectiveExtensions, type MessageDirective } from './message-directives.ts';
import { messageLinkTarget } from './message-link-target.ts';
import { extractGeneratedImages } from './image-edit-model.ts';

// Keep the message parser separate from output discovery and Marked's globals.
// Math runs before escape/text tokens and never changes fenced or inline code.
const messageParser = new Marked({ extensions: [
  ...messageDirectiveExtensions, legacyCitationExtension,
  { name: 'visualization', level: 'block', start: text => text.indexOf('visualize'), tokenizer(text) {
    const match = /^visualize([^\n]*?)(?:[ \t]*\n|$)/.exec(text);
    if (!match) return;
    try {
      const value: unknown = JSON.parse(match[1]!);
      if (value && typeof value === 'object' && 'path' in value && typeof value.path === 'string' &&
          value.path.startsWith('/') && /\.html?$/i.test(value.path) && !/[\x00-\x1f]/.test(value.path)) {
        return { type: 'visualization', raw: match[0], path: value.path, wide: 'mode' in value && value.mode === 'wide' };
      }
    } catch { /* Incomplete and invalid references stay readable. */ }
  } },
  { name: 'math', level: 'block', start: text => text.search(/\\\[|\$\$/), tokenizer(text) {
    const match = /^(?:\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$)(?:[ \t]*\n|$)/.exec(text);
    if (match) return { type: 'math', raw: match[0], text: (match[1] ?? match[2]!).trim(), display: true };
  } },
  { name: 'math', level: 'inline', start: text => text.search(/\\\(|\$/), tokenizer(text) {
    const match = /^(?:\\\(([^\n]*?)\\\)|\$(?!\s|\$)((?:\\.|[^$\n])+?)(?<!\s)\$(?!\d))/.exec(text);
    if (match) return { type: 'math', raw: match[0], text: match[1] ?? match[2]!, display: false };
  } },
  { name: 'sup', level: 'inline', start: text => text.search(/<sup\s*>|(?<!\^)\^(?!\^)/i), tokenizer(text) {
    const html = /^<sup\s*>([^\n]*?)<\/sup\s*>/i.exec(text);
    const caret = /^\^((?:\\.|[^\\^\s])+)\^(?!\^)/.exec(text);
    const match = html ?? caret;
    if (match) return { type: 'sup', raw: match[0], tokens: this.lexer.inlineTokens(match[1]!) };
  } },
] });

export function lexMessage(text: string) { return messageParser.lexer(text); }

export function nativeCitationOutputs(tokens: Token[], cwd: string) {
  const files = new Map<string, OutputFile>();
  walkTokens(tokens, token => {
    if (token.type !== 'message-directive') return;
    const citation = token as MessageDirective;
    if (!citation.complete || citation.name !== 'codex-file-citation' || citation.attributes.purpose !== 'output') return;
    const file = citationFile(citation.attributes, cwd);
    if (file && !files.has(file.path)) files.set(file.path, file);
  });
  return [...files.values()];
}

function markdownText(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'list') return (token as Tokens.List).items.map(item => markdownText(item.tokens)).join('');
    if (token.type === 'image') return decodeHTML((token as Tokens.Image).text);
    if ('tokens' in token && Array.isArray(token.tokens)) return markdownText(token.tokens);
    if (token.type === 'html' || token.type === 'code' || token.type === 'codespan') return token.text;
    if (token.type === 'text' || token.type === 'escape') return decodeHTML(token.text);
    return '';
  }).join('');
}

function onlyComment(line: string) {
  while (line.startsWith('<!--')) {
    const end = line.indexOf('-->');
    if (end < 0) return true;
    line = line.slice(end + 3).trimStart();
  }
  return !line || '<!--'.startsWith(line);
}

/** Pinned renderer dZa/fZa: the latest visible Markdown line is the live caption.
 * Public summaries stay inside the existing lazy Markdown parser boundary. */
export function latestReasoningHeading(summary: string): string | null {
  const lines = summary.trimEnd().split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!.trim();
    if (!line || onlyComment(line)) continue;
    if (/^[\p{L}\p{M}\p{N} .,!?'"’()-]+$/u.test(line) && !line.startsWith('-') && !/^\d+[.)](?: |$)/.test(line)) return line;
    const tokens = Lexer.lex(line);
    const text = markdownText(tokens).trim();
    if (!text) continue;
    const first = tokens[0];
    return first?.type === 'paragraph' && first.tokens?.length === 1 && first.tokens[0]?.type === 'strong' && text !== line
      ? latestReasoningHeading(text) ?? text : text;
  }
  return null;
}

export function linkedWorkspaceOutputs(turns: readonly TurnSummary[], cwd: string) {
  const directory = cwd.startsWith('/') && cwd !== '/' ? cwd.replace(/\/+$/, '') + '/' : undefined;
  const found = new Map<string, OutputFile>();
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (turn.status !== 'completed') continue;
    for (let j = turn.items.length - 1; j >= 0; j--) {
      const item = turn.items[j]!;
      if (item.type === 'imageGeneration') {
        // Saved images and URL-only generation events use the same normalization
        // as the conversation gallery. They explicitly identify an output.
        const generated = extractGeneratedImages([{ ...item, result: item.src ?? item.result }])[0]?.image;
        if (generated?.path) {
          const file = outputFromLink(generated.path, cwd);
          if (file && !found.has(file.path)) found.set(file.path, file);
        } else if (generated?.url) {
          const path = 'generated-image:' + turn.id + ':' + item.id;
          found.set(path, { path, name: generated.name, preview: 'image', url: generated.url });
        }
        continue;
      }
      if (item.type !== 'agentMessage' || typeof item.text !== 'string') continue;
      const text = item.text;
      if (!/[\[:]/.test(text)) continue;
      // Use the same token tree as the message, so code/escapes and native citations agree.
      walkTokens(lexMessage(text), token => {
        if (token.type === 'link' && messageLinkTarget(token.href, token.text)?.kind === 'skill') return;
        const citation = token.type === 'message-directive' ? token as MessageDirective : undefined;
        const file = citation?.complete && citation.name === 'codex-file-citation' && citation.attributes.purpose === 'output'
          ? citationFile(citation.attributes, cwd) : token.type === 'link' || token.type === 'image' ? outputFromLink(token.href, cwd) : undefined;
        if (file && directory && file.path.startsWith(directory) && !found.has(file.path)) found.set(file.path, file);
      });
    }
  }
  return [...found.values()];
}
