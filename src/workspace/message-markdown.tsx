import { decodeHTML } from 'entities';
import { CodeXml, CornerDownRight, WrapText } from 'lucide-react';
import { Lexer, type Token, type Tokens } from 'marked';
import { createContext, createElement, Fragment, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { highlightCode } from './code-highlighter.ts';
import { MessageCopy } from './message-copy.tsx';
import { fileFromLink, validPluginId, type OutputFile } from './output-types.ts';
import type { MessageDirective } from './message-directives.ts';
import { messageLinkTarget } from './message-link-target.ts';
import { NativeMessageDirective, NativeOutputCards, SpecialMessageLink } from './message-native-content.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';
import './code-highlighting.css';
import './message-links.css';
import type { EditableImage } from './image-edit-model.ts';
import { HtmlCodePreview, MathFormula, MermaidDiagram } from './markdown-rich-content.tsx';
import { Visualization } from './visualization.tsx';
import { ImagePreview } from './conversation-images.tsx';
import { useFileContextMenu } from './file-context-menu.tsx';

export const WorkspaceOutputLinks = createContext<{ cwd: string; hostId?: string; threadId?: string; open(file: OutputFile): void; openPage?(url: string): void;
  reveal?(file: OutputFile): void;
  appendPrompt?(text: string): void;
  openImages?(images: readonly EditableImage[], selectedId: string): void } | null>(null);
const StreamingMarkdown = createContext(false);
const InlineFollowup = createContext<((text: string) => void) | undefined>(undefined);
const MarkdownLinkContent = createContext(false);
const ExternalMarkdown = createContext(false);

const languages: Record<string, string> = { sh: 'Bash', bash: 'Bash', shell: 'Bash', ts: 'TypeScript', typescript: 'TypeScript',
  js: 'JavaScript', javascript: 'JavaScript', py: 'Python', python: 'Python', json: 'JSON', css: 'CSS', html: 'HTML' };
const codeControl = 'inline-grid size-9 shrink-0 place-items-center rounded-full text-default leading-5 hover:bg-primary-ghost-hover focus-visible:ring-2 focus-visible:ring-ring';
declare const __yardCodeHighlighterUrl: string;
type HighlightCode = typeof highlightCode;

function hasOpenFence(raw: string) {
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!open) return false;
  const tail = raw.trimEnd();
  const lastLine = tail.lastIndexOf('\n');
  const close = lastLine >= 0 ? /^ {0,3}(`{3,}|~{3,})$/.exec(tail.slice(lastLine + 1))?.[1] : undefined;
  return !close || close[0] !== open[0] || close.length < open.length;
}

function highlightedCode(highlight: HighlightCode, code: string, language: string): ReactNode {
  try {
    const result = highlight(code, language);
    if (result.language === 'plaintext') return code;
    const template = document.createElement('template');
    template.innerHTML = result.html;
    // Keep code as text and syntax spans. Never attach the parsed HTML to the page.
    function syntax(nodes: NodeListOf<ChildNode>): ReactNode {
      return Array.from(nodes, (node, index) => node instanceof HTMLSpanElement
        ? <span key={index} className={node.className}>{syntax(node.childNodes)}</span> : node.textContent);
    }
    return template.content.textContent === code ? syntax(template.content.childNodes) : code;
  } catch { return code; }
}

function CodeBlock({ token }: { token: Tokens.Code }) {
  const external = useContext(ExternalMarkdown);
  const streaming = useContext(StreamingMarkdown);
  if (external) return <pre><code>{token.text}</code></pre>;
  const language = token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  const complete = !streaming || !hasOpenFence(token.raw);
  const surface = <CodeSurface token={token} language={language} complete={complete} />;
  return complete && (language === 'mermaid' || language === 'mmd')
    ? <MermaidDiagram code={token.text} fallback={surface} />
    : surface;
}

function CodeSurface({ token, language, complete }: { token: Tokens.Code; language: string; complete: boolean }) {
  const [wrap, setWrap] = useState(false);
  const [highlight, setHighlight] = useState<HighlightCode>();
  const previewable = language === 'html' || language === 'svg';
  const [source, setSource] = useState(true);
  const [previewVisited, setPreviewVisited] = useState(false);
  const showingPreview = previewable && !source && complete;
  const name = (Object.hasOwn(languages, language) ? languages[language] : language) || 'Code';
  const canHighlight = !!language && token.text.length <= 64 * 1024;
  useEffect(() => {
    if (!canHighlight || highlight) return;
    let mounted = true;
    void (import(__yardCodeHighlighterUrl) as Promise<typeof import('./code-highlighter.ts')>).then(module => {
      if (mounted) setHighlight(() => module.highlightCode);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [canHighlight, highlight]);
  const code = useMemo(() => highlight && canHighlight ? highlightedCode(highlight, token.text, language) : token.text,
    [highlight, canHighlight, token.text, language]);
  return <div className="yard-source-code _Root_fab4p_2 _CodeSurface_fab4p_2 _Surface_fab4p_2 _CodeBlock_1fgd0_2 relative w-full min-w-0 contain-inline-size overflow-clip rounded-(--radius-3xl-base) border border-subtle text-default"
    data-code-block="true" data-wrap={wrap}>
    <div className="flex items-center font-sans text-sm select-none _ActionBar_fab4p_2 min-h-12 gap-2 py-1.5 ps-4 pe-1.5 font-medium text-default md:ps-5">
      <CodeXml size={20} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <div className="flex items-center flex-wrap justify-end gap-px print:hidden" data-code-block-controls="true">
        {previewable && complete && <button type="button" className="yard-source-code-mode" aria-pressed={!source}
          onClick={() => { setPreviewVisited(true); setSource(value => !value); }}>{source ? '预览' : '源码'}</button>}
        <button className={codeControl} type="button" title={wrap ? 'Disable word wrap' : 'Enable word wrap'}
          aria-label={wrap ? 'Disable word wrap' : 'Enable word wrap'} aria-pressed={wrap} onClick={() => setWrap(value => !value)}>
          <WrapText size={16} aria-hidden="true" />
        </button>
        {complete && <MessageCopy label="Copy code" text={token.text} className={codeControl} />}
      </div>
    </div>
    {previewVisited && complete && <div hidden={!showingPreview} inert={!showingPreview}>
      <HtmlCodePreview html={token.text} />
    </div>}
    <div className="text-size-chat overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset _Source_fab4p_2 px-4 pt-0 pb-3 md:px-5"
      dir="ltr" data-code-block-source="true" hidden={showingPreview} inert={showingPreview}>
      <code className={'yard-syntax block text-size-code _CodeContent_113q4_1 ' + (wrap ? 'whitespace-pre-wrap!' : 'whitespace-pre!')}>{code}</code>
    </div>
  </div>;
}

function externalLink(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? url.href : undefined;
  } catch { return undefined; }
}

function markup(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => <Fragment key={index}>{renderToken(token)}</Fragment>);
}

function MessageLink({ token }: { token: Tokens.Link }) {
  const external = useContext(ExternalMarkdown);
  const workspace = useContext(WorkspaceOutputLinks);
  const fileMenu = useFileContextMenu();
  if (external) {
    const href = externalLink(token.href);
    return href ? <a href={href} target="_blank" rel="noreferrer">{markup(token.tokens)}</a> : <span>{markup(token.tokens)}</span>;
  }
  const special = messageLinkTarget(token.href, token.text);
  const href = special?.kind === 'external' ? special.href : externalLink(token.href);
  const file = !href && fileFromLink(token.href, workspace?.cwd ?? '');
  const text = <MarkdownLinkContent value>{markup(token.tokens)}</MarkdownLinkContent>;
  if (token.href.startsWith('plugin://') && validPluginId(token.href.slice(9)) && token.text.startsWith('@')) {
    return <span className="_Mention_a4hbb_2 yard-source-output-mention" data-appearance="inline-mention"
      data-tone="accent" data-font-weight="medium" data-layout="inline-flow" plugin-mention-path={token.href}>
      <span aria-hidden="true" />{decodeHTML(token.text.slice(1))}
    </span>;
  }
  if (special && special.kind !== 'external') return <SpecialMessageLink href={token.href} label={token.text}>{text}</SpecialMessageLink>;
  const mention = (image?: boolean) => <span className="_Mention_a4hbb_2" data-appearance="inline-mention"
    data-font-weight="medium" data-layout="inline-flow" data-tone="accent" data-underline-on-hover="">
    {image !== undefined && <span className="_IconContainer_a4hbb_2 _SlotSizedIconContainer_a4hbb_2">
      <WorkspaceIcon name={image ? 'messageImage' : 'messageFile'} className="_Icon_a4hbb_2 _SlotSizedIcon_a4hbb_2" />
    </span>}
    <span className="_Label_a4hbb_2">{text}</span>
  </span>;
  if (href) return <a className="yard-source-message-link _ExternalMarkdownLink_1fgd0_2 _InlineMentionFocusRing_1fgd0_2"
    data-inline-mention-interactive="" href={href} target="_blank" rel="noopener noreferrer" title={token.title ?? undefined}
    onClick={event => {
      if (!workspace?.openPage || !/^https?:/.test(href) || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); workspace.openPage(href);
    }}>
    {mention()}
  </a>;
  if (file && workspace) {
    const open = () => workspace.open(file);
    const actions = { file, hostId: workspace.hostId ?? 'local', open,
      reveal: workspace.reveal ? () => workspace.reveal!(file) : undefined };
    return <span role="button" tabIndex={0} aria-haspopup="menu"
    className="yard-source-message-file-link yard-source-message-link _InlineMentionFocusRing_1fgd0_2"
    data-inline-mention-interactive="" data-file-reference="true" title={file.name}
    onContextMenu={event => fileMenu(event, actions)}
    onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
      else fileMenu(event, actions);
    }} onClick={open}>{mention(file.preview === 'image')}</span>;
  }
  return <span>{text}</span>;
}

function MessageParagraph({ tokens }: { tokens: Token[] }) {
  const workspace = useContext(WorkspaceOutputLinks);
  // Frames and native cards need their own block, including images embedded in prose.
  const blocks: ReactNode[] = [], pending: Token[] = [];
  const flush = () => { if (pending.length) blocks.push(<p key={blocks.length} className="_Paragraph_1fgd0_2" dir="auto">{markup(pending.splice(0))}</p>); };
  for (const item of tokens) {
    const htmlImage = item.type === 'image' && fileFromLink((item as Tokens.Image).href, workspace?.cwd ?? '')?.preview === 'html';
    if (htmlImage || item.type === 'message-directive' && ['artifact-template', 'task-stub', 'github-details', 'codex-inline-vis'].includes((item as MessageDirective).name)) {
      flush(); blocks.push(<Fragment key={blocks.length}>{renderToken(item)}</Fragment>);
    } else pending.push(item);
  }
  flush(); return <>{blocks}</>;
}

function followupLabel(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => {
    if (token.type === 'strong') return <strong className="font-semibold" key={index}>{followupLabel(token.tokens as Token[])}</strong>;
    if (token.type === 'em') return <em key={index}>{followupLabel(token.tokens as Token[])}</em>;
    return token.type === 'text' || token.type === 'escape' ? decodeHTML(String(token.text ?? '')) : token.raw;
  });
}

function Followup({ token }: { token: MessageDirective }) {
  const onFollowup = useContext(InlineFollowup);
  const streaming = useContext(StreamingMarkdown);
  const linked = useContext(MarkdownLinkContent);
  const prompt = token.attributes.prompt?.trim();
  if (!token.complete) return streaming ? null : token.raw;
  if (!onFollowup || linked || !prompt || !token.text.trim()) return markup(token.tokens ?? []);
  return <span role="button" tabIndex={0} className="yard-inline-followup" onClick={() => onFollowup(prompt)}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onFollowup(prompt);
    }}>
    <span className="yard-inline-followup-arrow" aria-hidden="true"><CornerDownRight size={20} strokeWidth={1.5} /></span>
    <span className="whitespace-normal">{followupLabel(token.tokens ?? [])}</span>
  </span>;
}

function renderToken(token: Token): ReactNode {
  switch (token.type) {
    case 'space': case 'def': return null;
    case 'paragraph': return <MessageParagraph tokens={(token as Tokens.Paragraph).tokens} />;
    case 'heading': {
      const heading = token as Tokens.Heading;
      return createElement('h' + heading.depth, { dir: 'auto', className: '_Heading_1fgd0_2' }, markup(heading.tokens));
    }
    case 'text': {
      const text = token as Tokens.Text;
      return text.tokens?.length ? markup(text.tokens) : decodeHTML(text.text);
    }
    case 'escape': return decodeHTML((token as Tokens.Escape).text);
    case 'strong': return <strong className="font-semibold">{markup((token as Tokens.Strong).tokens)}</strong>;
    case 'em': return <em>{markup((token as Tokens.Em).tokens)}</em>;
    case 'del': return <del>{markup((token as Tokens.Del).tokens)}</del>;
    case 'sup': return <sup>{markup(token.tokens as Token[])}</sup>;
    case 'message-directive': return token.name === 'codex-followup' ? <Followup token={token as MessageDirective} /> :
      <NativeMessageDirective token={token as MessageDirective}>{token.tokens ? markup(token.tokens as Token[]) : undefined}</NativeMessageDirective>;
    case 'codespan': return <code className="_InlineCode_1fgd0_2">{(token as Tokens.Codespan).text}</code>;
    case 'code': return <CodeBlock token={token as Tokens.Code} />;
    case 'br': return <br />;
    case 'hr': return <hr className="_HorizontalRule_1fgd0_2" />;
    case 'blockquote': return <blockquote className="_Blockquote_1fgd0_2">{markup((token as Tokens.Blockquote).tokens)}</blockquote>;
    case 'list': {
      const list = token as Tokens.List;
      const tasks = list.items.some(item => item.task);
      const children = list.items.map((item, index) => <li key={index} className={'_ListItem_1fgd0_2' + (item.task ? ' _TaskListItem_1fgd0_2' : '')}>
        {markup(item.tokens)}
      </li>);
      return list.ordered ?
        <ol className="_List_1fgd0_2 _OrderedList_1fgd0_2" dir="auto" start={typeof list.start === 'number' ? list.start : undefined}>{children}</ol> :
        <ul className={'_List_1fgd0_2 _UnorderedList_1fgd0_2' + (tasks ? ' _TaskList_1fgd0_2' : '')} dir="auto">{children}</ul>;
    }
    case 'checkbox': return <input aria-label="Task" type="checkbox" disabled checked={(token as Tokens.Checkbox).checked} readOnly />;
    case 'link': return <MessageLink token={token as Tokens.Link} />;
    case 'image': return <MarkdownImage token={token as Tokens.Image} />;
    case 'table': {
      const table = token as Tokens.Table;
      return <div className="_TableContainer_1fgd0_2"><div className="yard-source-table-scroll _TableScroller_1fgd0_2">
        <div className="_TableWrapper_1fgd0_2"><table className="_Table_1fgd0_2">
          <thead><tr className="_TableRow_1fgd0_2">{table.header.map((cell, index) => <th key={index} className="_TableHeaderCell_1fgd0_2"
            style={{ textAlign: cell.align ?? undefined }}>{markup(cell.tokens)}</th>)}</tr></thead>
          <tbody className="_TableBody_1fgd0_2">{table.rows.map((row, index) => <tr key={index} className="_TableRow_1fgd0_2">{row.map((cell, index) =>
            <td key={index} className="_TableCell_1fgd0_2" style={{ textAlign: cell.align ?? undefined }}>{markup(cell.tokens)}</td>)}</tr>)}</tbody>
        </table></div></div></div>;
    }
    case 'math': return <MathFormula text={token.text as string} display={token.display === true} />;
    case 'visualization': return <Visualization key={token.path as string} path={token.path as string} wide={token.wide === true} />;
    case 'html': return /^<br\s*\/?>$/i.test(token.raw.trim()) ? <br /> : token.raw;
    // React escapes unsupported HTML; model output never becomes live markup.
    default: return token.raw;
  }
}

export const MessageMarkdown = memo(function MessageMarkdown({ text, lex, streaming, onFollowup }: {
  text: string; lex(text: string): Token[]; streaming: boolean; onFollowup?: (text: string) => void;
}) {
  const tokens = useMemo(() => lex(text), [lex, text]);
  return <StreamingMarkdown value={streaming}><InlineFollowup value={onFollowup}>{markup(tokens)}
    <NativeOutputCards tokens={tokens} /></InlineFollowup></StreamingMarkdown>;
});

export const MarkdownFileBlocks = memo(function MarkdownFileBlocks({ tokens, partial }: { tokens: Token[]; partial: boolean }) {
  return <div className="yard-source-message-markdown _MarkdownRoot_1fgd0_2" data-markdown-text-style="assistant-message" dir="auto">
    <StreamingMarkdown value={partial}>{markup(tokens)}<NativeOutputCards tokens={tokens} /></StreamingMarkdown>
  </div>;
});

export const ExternalMarkdownBlocks = memo(function ExternalMarkdownBlocks({ text }: { text: string }) {
  const tokens = useMemo(() => Lexer.lex(text, { gfm: true }), [text]);
  return <ExternalMarkdown value><div dir="auto">{markup(tokens)}</div></ExternalMarkdown>;
});

function MarkdownImage({ token }: { token: Tokens.Image }) {
  const external = useContext(ExternalMarkdown);
  const workspace = useContext(WorkspaceOutputLinks);
  const linked = useContext(MarkdownLinkContent);
  const [failed, setFailed] = useState<string>();
  const [preview, setPreview] = useState(false);
  const alt = decodeHTML(token.text);
  if (external) return <span>{alt || 'Image'}</span>;
  const file = fileFromLink(token.href, workspace?.cwd ?? '');
  if (file?.preview === 'html') return linked ? <span>{alt}</span> :
    <Visualization key={file.path} path={file.path} wide={false} title={alt || token.title || undefined} />;
  let src: string | undefined;
  let name = 'image';
  try {
    const base = workspace?.cwd.startsWith('/') ? new URL('file://' + workspace.cwd.replace(/\/+$/, '').split('/').map(encodeURIComponent).join('/') + '/') : undefined;
    const url = new URL(token.href.startsWith('sandbox:/') ? token.href.slice(8) : token.href, base);
    name = url.pathname.split('/').at(-1) || 'image';
    try { name = decodeURIComponent(name); } catch { /* Keep a literal URL filename. */ }
    if (url.protocol === 'https:' || url.protocol === 'http:') src = url.href;
    else if (url.protocol === 'file:' && !url.host && !/%2f|%5c/i.test(url.pathname)) {
      const path = decodeURIComponent(url.pathname);
      if (!/[\x00-\x1f\\]/.test(path)) src = '/api/files/content?' + new URLSearchParams({ path, hostId: workspace?.hostId ?? 'local' });
    }
  } catch { /* Incomplete or unsupported image URLs remain readable. */ }
  if (!src || failed === src) return <span>{alt}</span>;
  const image = <img className="yard-source-markdown-image" src={src} alt={alt} title={token.title ?? undefined}
    loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(src)} />;
  if (linked) return image;
  return <>
    <button type="button" className="yard-source-markdown-image-button" aria-label={alt || 'Image preview'}
      onClick={event => { event.stopPropagation(); setPreview(true); }}>
      {image}
    </button>
    {preview && createPortal(<ImagePreview image={{ url: src, name }} hostId={workspace?.hostId ?? 'local'}
      label={alt || 'Image preview'} close={() => setPreview(false)} />, document.body)}
  </>;
}
