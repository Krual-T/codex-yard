import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { rendererAssets } from '../native/renderer-assets.ts';
import { textFileLanguage } from './file-type.ts';
import { findTextMatches, sourceLine, type TextMatch } from './text-file-model.ts';
import './text-file-viewer.css';

type Run = { text: string; className?: string };
type Highlight = (text: string, language: string) => { html: string; language: string };

function syntaxLines(text: string, html: string): Run[][] | undefined {
  const template = document.createElement('template');
  template.innerHTML = html;
  if (template.content.textContent !== text) return;
  const lines: Run[][] = [[]];
  const visit = (nodes: NodeListOf<ChildNode>, classes = '') => {
    for (const node of nodes) {
      if (node instanceof HTMLSpanElement) visit(node.childNodes, [classes, node.className].filter(Boolean).join(' '));
      else {
        const parts = (node.textContent ?? '').split('\n');
        for (let index = 0; index < parts.length; index++) {
          if (index) lines.push([]);
          if (parts[index]) lines.at(-1)!.push({ text: parts[index]!, className: classes || undefined });
        }
      }
    }
  };
  visit(template.content.childNodes);
  return lines;
}

function HighlightedLine({ runs, matches, active }: { runs: readonly Run[]; matches: readonly TextMatch[]; active?: TextMatch }) {
  let column = 0;
  return runs.map((run, index) => {
    const start = column;
    column += run.text.length;
    if (!matches.length) return <span key={index} className={run.className}>{run.text}</span>;
    const fragments = [];
    let offset = 0;
    for (const match of matches) {
      const from = Math.max(0, match.column - start), to = Math.min(run.text.length, match.column + match.length - start);
      if (from >= to) continue;
      fragments.push(run.text.slice(offset, from), <mark key={from} data-active-match={match === active}>{run.text.slice(from, to)}</mark>);
      offset = to;
    }
    fragments.push(run.text.slice(offset));
    return <span key={index} className={run.className}>{fragments}</span>;
  });
}

export function TextFileViewer({ text, name, line, endLine }: { text: string; name: string; line?: number; endLine?: number }) {
  const lines = useMemo(() => text.replace(/\r\n/g, '\n').split('\n'), [text]);
  const [query, setQuery] = useState(''), [matchIndex, setMatchIndex] = useState(0);
  const deferred = useDeferredValue(query);
  const matches = useMemo(() => findTextMatches(lines, deferred), [lines, deferred]);
  const byLine = useMemo(() => {
    const values = new Map<number, TextMatch[]>();
    for (const match of matches) {
      const previous = values.get(match.line);
      if (previous) previous.push(match); else values.set(match.line, [match]);
    }
    return values;
  }, [matches]);
  const active = matches[matchIndex % (matches.length || 1)];
  const [target, setTarget] = useState(line), [goto, setGoto] = useState(String(line ?? ''));
  const [limit, setLimit] = useState(Math.max(1000, line ?? 0));
  const [highlighted, setHighlighted] = useState<Run[][]>();
  const container = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), location = useRef<HTMLInputElement>(null);
  const language = textFileLanguage(name);
  useEffect(() => {
    setHighlighted(undefined);
    if (text.length > 256 * 1024 || language === 'plaintext') return;
    let active = true;
    void (import(rendererAssets.codeHighlighter) as Promise<{ highlightCode: Highlight }>).then(module => {
      const result = module.highlightCode(text, language);
      if (active && result.language !== 'plaintext') setHighlighted(syntaxLines(text, result.html));
    }).catch(() => {});
    return () => { active = false; };
  }, [text, language]);
  useEffect(() => { if (line) { setTarget(line); setGoto(String(line)); setQuery(''); } }, [line, endLine]);
  const selected = active?.line ?? target;
  const shown = Math.max(limit, selected ?? 0);
  useLayoutEffect(() => {
    if (!selected) return;
    const target = active ? container.current?.querySelector('[data-active-match="true"]') : container.current?.querySelector(`[data-source-line="${selected}"]`);
    target?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [selected, active?.column, shown, text, highlighted]);
  const move = (direction: number) => setMatchIndex(value => (value + direction + matches.length) % (matches.length || 1));
  return <section className="yard-source-text-viewer" aria-label={name + ' source'} onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ['f', 'g'].includes(event.key.toLowerCase())) {
      event.preventDefault(); (event.key.toLowerCase() === 'f' ? search : location).current?.focus();
    }
  }}>
    <div className="yard-source-text-toolbar">
      <label><Search size={13} aria-hidden="true" /><input ref={search} type="search" aria-label="Find in file" placeholder="Find in file"
        value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0); }} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
          if (event.key === 'Escape') setQuery('');
        }} /></label>
      {query && <><span role="status" aria-live="polite">{matches.length ? `${matchIndex % matches.length + 1}/${matches.length}` : 'No matches'}</span>
        <button type="button" aria-label="Previous match" disabled={!matches.length} onClick={() => move(-1)}><ChevronUp size={14} aria-hidden="true" /></button>
        <button type="button" aria-label="Next match" disabled={!matches.length} onClick={() => move(1)}><ChevronDown size={14} aria-hidden="true" /></button></>}
      <form onSubmit={event => { event.preventDefault(); const value = sourceLine(goto, lines.length); if (value) { setQuery(''); setTarget(value); } }}>
        <input ref={location} type="number" min={1} max={lines.length} aria-label="Go to line" placeholder="Line" value={goto} onChange={event => setGoto(event.target.value)} />
        <button type="submit">Go</button>
      </form>
    </div>
    <div ref={container} className="yard-source-text-scroll">
      <pre className="yard-source-file-text"><code>{lines.slice(0, shown).map((value, index) => <span key={index} className="yard-source-text-line"
        data-source-line={index + 1} data-selected-line={active ? index + 1 === active.line : !!target && index + 1 >= target && index + 1 <= (target === line ? endLine ?? target : target)}>
        <span className="yard-source-line-number" aria-hidden="true">{index + 1}</span><span className="yard-source-line-content">
          <HighlightedLine runs={highlighted?.[index] ?? [{ text: value }]} matches={byLine.get(index + 1) ?? []} active={active} />{'\n'}</span>
      </span>)}</code></pre>
      {lines.length > shown && <button type="button" className="yard-source-text-more" onClick={() => setLimit(shown + 1000)}>
        Show next {Math.min(1000, lines.length - shown)} lines ({lines.length.toLocaleString()} total)</button>}
    </div>
  </section>;
}
