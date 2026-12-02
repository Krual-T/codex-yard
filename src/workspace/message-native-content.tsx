import { AtSign, ChevronDown, ChevronRight, FileText, Globe, LayoutGrid, MessageSquare } from 'lucide-react';
import type { Token } from 'marked';
import { createContext, lazy, Suspense, useContext, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { workspaceThreadRoute } from '../native/history-startup.ts';
import { citationFile, hiddenMessageDirectives, type MessageDirective } from './message-directives.ts';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { externalMessageUrl, messageLinkTarget, type MessageResource } from './message-link-target.ts';
import { fileFromLink, outputFileUrl, type OutputFile } from './output-types.ts';
import { nativeCitationOutputs } from './output-files.ts';
import { Visualization } from './visualization.tsx';
import { useFileContextMenu } from './file-context-menu.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';
import './message-native-content.css';

export const WorkspaceMessageActions = createContext<{ navigate(route: string): void; suggestTask(prompt: string): void } | null>(null);
const ResourceDetails = lazy(() => import('./message-resource-details.tsx'));
const TemplateDetails = lazy(() => import('./message-resource-details.tsx').then(module => ({ default: module.ArtifactTemplateDetails })));
export const replyOutlineButton = 'yard-reply-outline-button no-drag cursor-interaction items-center select-none disabled:cursor-default focus:outline-hidden disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0 whitespace-nowrap flex border gap-1 rounded-full border-default bg-primary-soft-alpha not-disabled:hover:bg-primary-ghost-hover text-sm';

export function ReplyFileIcon({ file, size = 20 }: { file: Pick<OutputFile, 'name'>; size?: number }) {
  const name = /\.docx?$/i.test(file.name) ? 'fileWord' : /\.(xlsx?|csv)$/i.test(file.name) ? 'fileExcel'
    : /\.pptx?$/i.test(file.name) ? 'filePowerPoint' : /\.pdf$/i.test(file.name) ? 'filePdf' : 'fileText';
  const color = name === 'fileWord' ? '#0285ff' : name === 'fileExcel' ? '#00a240' : name === 'filePowerPoint' ? '#ed6c47' : name === 'filePdf' ? '#f40f02' : undefined;
  return <span className="yard-reply-file-icon inline-flex" style={{ color, width: size, height: size }}><WorkspaceIcon name={name} size={size} /></span>;
}

export function MessageMention({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return <span className="_Mention_a4hbb_2" data-appearance="inline-mention" data-font-weight="medium" data-layout="inline-flow"
    data-tone="accent" data-underline-on-hover="">
    {icon && <span className="_IconContainer_a4hbb_2 _SlotSizedIconContainer_a4hbb_2"><span className="yard-reply-mention-icon _Icon_a4hbb_2 _SlotSizedIcon_a4hbb_2">{icon}</span></span>}
    <span className="_Label_a4hbb_2">{children}</span>
  </span>;
}

export function ResourceMention({ resource, children }: { resource: MessageResource; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const workspace = useContext(WorkspaceOutputLinks);
  return <>
    <button type="button" className="yard-source-message-link yard-reply-mention _InlineMentionFocusRing_1fgd0_2"
      data-message-resource={resource.kind} title={resource.kind === 'mcp-resource' ? resource.server + ': ' + resource.uri : resource.id}
      onClick={() => setOpen(true)}>
      <MessageMention icon={resource.kind === 'plugin' ? <WorkspaceIcon name="mentionPlugin" /> : resource.kind === 'mcp-resource' ? <WorkspaceIcon name="mentionResource" /> : <AtSign />}>{children}</MessageMention>
    </button>
    {open && createPortal(<Suspense fallback={null}><ResourceDetails resource={resource} hostId={workspace?.hostId ?? 'local'}
      threadId={workspace?.threadId} cwd={workspace?.cwd} close={() => setOpen(false)} /></Suspense>, document.body)}
  </>;
}

export function NativeFileCitation({ attributes }: { attributes: Record<string, string> }) {
  const workspace = useContext(WorkspaceOutputLinks);
  const fileMenu = useFileContextMenu();
  const file = citationFile(attributes, workspace?.cwd ?? '');
  const external = attributes.path && externalMessageUrl(attributes.path);
  const target = file?.artifact?.target;
  const location = target?.artifactKind === 'document' ? `page ${target.pageNumber}`
    : target?.artifactKind === 'presentation' ? [target.slideNumber && `slide ${target.slideNumber}`, target.objectId && file?.artifact?.label].filter(Boolean).join(', ')
    : target?.artifactKind === 'workbook' ? 'range' in target ? `${target.sheet}!${target.range}` : file?.artifact?.label && `${target.sheet}, ${file.artifact.label}`
    : file?.line ? (file.endLine && file.endLine !== file.line ? `lines ${file.line}–${file.endLine}` : `line ${file.line}`) : undefined;
  const label = file ? file.name + (location ? ` (${location})` : '') : attributes.label || attributes.title || attributes.path;
  if (external) return <a className="yard-source-message-link _ExternalMarkdownLink_1fgd0_2 _InlineMentionFocusRing_1fgd0_2"
    href={external} target="_blank" rel="noopener noreferrer"><MessageMention icon={<FileText />}>{label}</MessageMention></a>;
  if (!file || !workspace) return label ?? null;
  const actions = { file, hostId: workspace.hostId ?? 'local', open: () => workspace.open(file),
    reveal: workspace.reveal ? () => workspace.reveal!(file) : undefined };
  return <button type="button" className="yard-source-message-link yard-reply-mention _InlineMentionFocusRing_1fgd0_2"
    data-file-reference="true" data-citation-purpose={attributes.purpose} title={file.path} aria-label={label} aria-haspopup="menu"
    onClick={actions.open} onContextMenu={event => fileMenu(event, actions)}
    onKeyDown={event => fileMenu(event, actions)}><MessageMention icon={<ReplyFileIcon file={file} />}>{label}</MessageMention></button>;
}

function NativeOutputCard({ file }: { file: OutputFile }) {
  const workspace = useContext(WorkspaceOutputLinks), menuId = useId(), menu = useRef<HTMLDivElement>(null);
  const kind = /\.docx?$/i.test(file.name) ? 'Word' : /\.xlsx?$/i.test(file.name) ? 'Excel' : /\.pptx?$/i.test(file.name) ? 'PowerPoint' : /\.pdf$/i.test(file.name) ? 'PDF' : 'File';
  return <div className="yard-reply-output-card flex flex-col overflow-hidden font-sans text-default electron:elevation-stroke bg-surface-elevated-secondary/50 rounded-lg" data-native-output={file.path}>
    <div className="group/resource-card relative">
      <button type="button" className="yard-reply-output-open absolute inset-0 rounded-[inherit] hover:bg-primary-ghost-hover/30 focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={'Open ' + file.name} onClick={() => workspace?.open(file)} />
      <span className="relative flex min-w-0 items-center gap-2.5 px-3 py-3 text-start pointer-events-none">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-secondary/92 text-secondary"><ReplyFileIcon file={file} size={24} /></span>
        <span className="flex min-w-0 flex-1 flex-col"><span className="truncate text-default text-size-chat font-medium">{file.name}</span>
          <span className="truncate text-secondary text-size-chat-sm">{kind}</span></span>
        <button type="button" className={replyOutlineButton + ' pointer-events-auto button-toolbar rounded-button-toolbar px-2 py-0 leading-[18px]'}
          popoverTarget={menuId} aria-haspopup="menu" onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (menu.current) { menu.current.style.left = Math.max(8, Math.min(innerWidth - 188, rect.right - 180)) + 'px'; menu.current.style.top = rect.bottom + 4 + 'px'; }
          }}>Open with <ChevronDown size={12} aria-hidden="true" /></button>
      </span>
      <div popover="auto" ref={menu} id={menuId} role="menu" aria-label={'Open ' + file.name + ' with'} className="yard-reply-output-menu rounded-xl border border-default bg-surface-elevated-secondary text-default"
        onToggle={event => { if (event.newState === 'open') menu.current?.querySelector('button')?.focus(); }}
        onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
          const index = items.indexOf(document.activeElement as HTMLElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          event.preventDefault(); items[next]?.focus();
        }}>
        <button type="button" role="menuitem" onClick={() => { menu.current?.hidePopover(); workspace?.open(file); }}>Preview in Yard</button>
        <a role="menuitem" href={outputFileUrl(file, 'download', workspace?.hostId ?? 'local')} download={file.name} onClick={() => menu.current?.hidePopover()}>Download</a>
      </div>
    </div>
  </div>;
}

export function NativeOutputCards({ tokens }: { tokens: Token[] }) {
  const workspace = useContext(WorkspaceOutputLinks);
  const files = nativeCitationOutputs(tokens, workspace?.cwd ?? '');
  return workspace && files.length ? <div className="yard-reply-output-cards mt-3 flex w-full flex-col gap-3">
    {files.map(file => <NativeOutputCard key={file.path} file={file} />)}
  </div> : null;
}

const templateKinds: Record<string, { label: string; noun: string; extension?: string }> = {
  document: { label: 'Document template', noun: 'document', extension: 'docx' },
  presentation: { label: 'Presentation template', noun: 'presentation', extension: 'pptx' },
  spreadsheet: { label: 'Spreadsheet template', noun: 'spreadsheet', extension: 'xlsx' },
  site: { label: 'Site template', noun: 'Site' },
  'google-docs': { label: 'Google Docs template', noun: 'Google Doc', extension: 'png' },
  'google-slides': { label: 'Google Slides template', noun: 'Google Slides presentation', extension: 'png' },
  'google-sheets': { label: 'Google Sheets template', noun: 'Google Sheet', extension: 'png' },
};

function ArtifactTemplate({ attributes }: { attributes: Record<string, string> }) {
  const workspace = useContext(WorkspaceOutputLinks);
  const kind = attributes.artifact_kind ?? '', info = templateKinds[kind], name = attributes.display_name?.trim();
  const directory = attributes.skill_directory?.replace(/\/+$/, ''), skillName = attributes.skill_name;
  const [opened, setOpened] = useState(false);
  if (!info || !name || !directory?.startsWith('/') || /[\x00-\x1f]/.test(directory) || !skillName?.startsWith('artifact-template-')) return null;
  const skill = citationFile({ path: directory + '/SKILL.md' }, workspace?.cwd ?? '');
  const preview = info.extension && citationFile({ path: directory + '/assets/reference.' + info.extension }, workspace?.cwd ?? '');
  const use = () => workspace?.appendPrompt?.(`Create a ${info.noun} using this [$${skillName}](<${directory}/SKILL.md>) about…`);
  const iconFile = { name: 'reference.' + (info.extension === 'png' ? kind === 'google-slides' ? 'pptx' : kind === 'google-sheets' ? 'xlsx' : 'docx' : info.extension) };
  return <article className="tortilla-result yard-reply-template my-3 flex w-full flex-col gap-2" aria-label={name} data-template-kind={kind}>
    <div className="tortilla-result-chip flex w-full items-center gap-3 rounded-xl border border-primary-outline bg-surface p-3">
      <button type="button" className="tortilla-result-open flex min-w-0 flex-1 items-center gap-3 rounded-lg text-start"
        aria-label={'Open ' + name} onClick={() => setOpened(value => !value)}>
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-secondary">
          {kind === 'site' ? <LayoutGrid className="size-6" aria-hidden="true" /> : <ReplyFileIcon file={iconFile} size={24} />}
          <span className="absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-sm border border-default bg-surface"><WorkspaceIcon name="templateCreator" size={12} /></span>
        </span>
        <span className="min-w-0 flex-1"><span className="block truncate text-base font-medium text-default">{name}</span>
          <span className="block text-sm text-secondary">{info.label}</span></span>
      </button>
      <button type="button" className={replyOutlineButton + ' min-h-9 px-3 font-medium'} disabled={!workspace?.appendPrompt} onClick={use}>Use template</button>
    </div>
    {opened && createPortal(<Suspense fallback={null}><TemplateDetails name={name} label={info.label} preview={preview || undefined} skill={skill}
      use={use} close={() => setOpened(false)} /></Suspense>, document.body)}
  </article>;
}

export function NativeMessageDirective({ token, children }: { token: MessageDirective; children?: ReactNode }) {
  const actions = useContext(WorkspaceMessageActions);
  const workspace = useContext(WorkspaceOutputLinks);
  if (hiddenMessageDirectives.has(token.name) || (!token.complete && !token.text)) return null;
  switch (token.name) {
    case 'codex-file-citation': return <NativeFileCitation attributes={token.attributes} />;
    case 'codex-inline-vis': {
      const file = citationFile({ path: token.attributes.path ?? token.attributes.file ?? '' }, workspace?.cwd ?? '');
      return file?.preview === 'html' ? <Visualization path={file.path} wide={token.attributes.mode === 'wide'} /> : null;
    }
    case 'artifact-template': return <ArtifactTemplate attributes={token.attributes} />;
    case 'task-stub': return <div className="yard-reply-task mt-1 mb-3 flex w-full items-center rounded-xl border border-primary-outline bg-surface-secondary px-3 py-3">
      <div className="flex min-w-0 flex-1 flex-col"><span className="text-sm text-tertiary">Suggested task</span>
        <span className="text-sm font-medium">{token.attributes.title}</span></div>
      <div className="flex items-center gap-2 text-sm"><button type="button" className={replyOutlineButton + ' px-2 py-0.5 leading-[18px]'} disabled={!token.complete || !actions || !token.text.trim()}
        onClick={() => actions?.suggestTask(token.text)}>Use suggestion</button></div>
    </div>;
    case 'page-preview': {
      const page = messageLinkTarget('page://' + token.attributes.page_id + (token.attributes.block_id ? '#' + token.attributes.block_id : ''));
      return page?.kind === 'page' ? <a className="yard-reply-page yard-source-message-link" href={page.href} target="_blank" rel="noopener noreferrer">
        <MessageMention icon={<FileText />}>Open page</MessageMention></a> : null;
    }
    case 'github-details': return <details className="yard-reply-details group my-3 rounded-xl border border-border/30 bg-surface-secondary/15 px-4 py-3"
      open={token.attributes.open === 'true' || undefined}>
      <summary className="flex cursor-interaction list-none items-center gap-1.5 text-size-chat font-medium text-default marker:hidden [&::-webkit-details-marker]:hidden">
        <ChevronRight className="icon-2xs shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />{token.attributes.summary}
      </summary><div className="pt-2">{children}</div>
    </details>;
    default: return null;
  }
}

export function SpecialMessageLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const actions = useContext(WorkspaceMessageActions), workspace = useContext(WorkspaceOutputLinks);
  const target = messageLinkTarget(href, label);
  if (!target || target.kind === 'external') return undefined;
  if (target.kind === 'hidden') return null;
  if (target.kind === 'app' || target.kind === 'plugin' || target.kind === 'mcp-resource') return <ResourceMention resource={target}>{children}</ResourceMention>;
  const icon = target.kind === 'thread' ? <MessageSquare /> : target.kind === 'site' ? <WorkspaceIcon name="mentionSite" /> : target.kind === 'browser-tab' ? <Globe /> : target.kind === 'skill' ? <WorkspaceIcon name="mentionSkill" /> : <FileText />;
  const mention = <MessageMention icon={icon}>{children}</MessageMention>;
  if (target.kind === 'site') return <span className="yard-reply-mention" role="group" title={target.id} data-site-reference={target.id}>{mention}</span>;
  if (target.kind === 'skill') {
    const file = fileFromLink(target.path, workspace?.cwd ?? '');
    return file && workspace ? <button type="button" className="yard-source-message-link yard-reply-mention" title={file.path}
      onClick={() => workspace.open(file)}>{mention}</button> : <span>{mention}</span>;
  }
  const route = target.kind === 'thread' ? workspaceThreadRoute(target.hostId ?? workspace?.hostId ?? 'local', target.id) : undefined;
  const url = route ? '/?initialRoute=' + encodeURIComponent(route) : 'href' in target ? target.href : undefined;
  return <a className="yard-source-message-link _InlineMentionFocusRing_1fgd0_2" href={url}
    {...(route ? {} : { target: '_blank', rel: 'noopener noreferrer' })} onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
      if (route && actions) { event.preventDefault(); actions.navigate(route); }
      else if (target.kind === 'browser-tab' && workspace?.openPage) { event.preventDefault(); workspace.openPage(target.href); }
    }}>{mention}</a>;
}
