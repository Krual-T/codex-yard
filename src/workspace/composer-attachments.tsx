import { Download, FileText, LoaderCircle, Paperclip, RotateCw, Undo2, X } from 'lucide-react';
import { WorkspaceIcon } from './workspace-icon.tsx';
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { pastedTextRestoreLimit, type PastedText, type PromptAttachment } from './composer-input.ts';
import { stageComposerFile } from './host.ts';
import { attachmentOutput, attachmentUrl, outputFileUrl, type OutputFile } from './output-types.ts';
import { ImagePreview } from './conversation-images.tsx';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { FileTypeIcon } from './file-type-icon.tsx';
import { AttachmentThumbnail } from './attachment-thumbnail.tsx';
import './composer-file-attachments.css';

const OutputPreview = lazy(() => import('./output-preview.tsx').then(module => ({ default: module.OutputPreview })));

type Upload = { id: string; name: string; file?: PromptAttachment; source?: File; error?: string; pastedText?: PastedText };
type Uploads = { scope: string; items: Upload[] };

export function useComposerAttachments(scope: string, hostId: string) {
  const context = hostId + '\0' + scope;
  const [state, setState] = useState<Uploads>(() => ({ scope: context, items: [] }));
  const active = useRef<object | null>(null);
  if (state.scope !== context) setState({ scope: context, items: [] });
  useLayoutEffect(() => {
    active.current = {};
    return () => { active.current = null; };
  }, [context]);
  const items = state.scope === context ? state.items : [];
  const latest = useRef(items);
  latest.current = items;

  function upload(file: File, id: string, token: object) {
    void stageComposerFile(file, hostId).then(staged => {
      if (active.current !== token) return;
      setState(previous => ({ ...previous, items: previous.items.map(row => row.id === id
        ? { id, name: row.name, file: { ...staged, ...(row.pastedText ? { pastedText: row.pastedText } : {}) } } : row) }));
    }, error => {
      if (active.current !== token) return;
      setState(previous => ({ ...previous, items: previous.items.map(row => row.id === id
        ? { ...row, error: error instanceof Error ? error.message : String(error) } : row) }));
    });
  }

  function add(files: File[], pastedText?: PastedText) {
    const token = active.current;
    if (!token || !files.length) return;
    const added = files.map(file => ({ id: crypto.randomUUID(), name: file.name, source: file, ...(pastedText ? { pastedText } : {}) }));
    setState(previous => ({ scope: context, items: [...previous.items, ...added] }));
    added.forEach(row => upload(row.source, row.id, token));
  }

  function addPastedText(text: string) {
    add([new File([text], 'Pasted text.txt', { type: 'text/plain;charset=utf-8' })],
      { characterCount: text.length, preview: text.slice(0, 500) });
  }

  async function readPastedText(id: string) {
    const row = items.find(item => item.id === id);
    const token = active.current;
    if (!row || !token || !(row.pastedText ?? row.file?.pastedText)) return;
    let text: string;
    if (row.source) text = await row.source.text();
    else if (row.file) {
      const response = await fetch(outputFileUrl({ ...row.file, preview: 'text' }, 'content', hostId, pastedTextRestoreLimit * 4));
      if (!response.ok) throw new Error('Could not read pasted text. Try again.');
      text = await response.text();
    } else return;
    if (active.current !== token || !latest.current.some(item => item.id === id)) return;
    if (text.length > pastedTextRestoreLimit) throw new Error('Only pasted text up to 25,000 characters can be moved to the composer.');
    return text;
  }

  function retry(id: string) {
    const row = items.find(row => row.id === id);
    const token = active.current;
    if (!row?.source || !row.error || !token) return;
    setState(previous => ({ ...previous, items: previous.items.map(row => row.id === id ? { ...row, error: undefined } : row) }));
    upload(row.source, id, token);
  }

  function remove(ids: readonly string[]) {
    const removed = new Set(ids);
    setState(previous => ({ ...previous, items: previous.items.filter(row => !removed.has(row.id)) }));
  }

  function restore(files: readonly PromptAttachment[]) {
    if (!files.length) return;
    setState(previous => ({ scope: context, items: [...previous.items, ...files.filter(file => !previous.items.some(row =>
      file.generatedImage ? row.file?.generatedImage?.id === file.generatedImage.id : row.file?.path === file.path))
      .map(file => ({ id: file.generatedImage ? 'image-playground:' + file.generatedImage.id : crypto.randomUUID(), name: file.name, file }))] }));
  }

  function replaceGenerated(files: readonly PromptAttachment[]) {
    setState(previous => ({ scope: context, items: [...previous.items.filter(row => !row.file?.generatedImage),
      ...files.map(file => ({ id: 'image-playground:' + file.generatedImage!.id, name: file.name, file }))] }));
  }

  const failed = items.find(row => row.error);
  return { items, pending: items.some(row => !row.file), error: failed ? failed.name + ': ' + failed.error : undefined,
    add, addPastedText, readPastedText, retry, remove, restore, replaceGenerated };
}

export function AttachmentPicker({ add, disabled, picker, folderPicker, open, opened }: {
  add(files: File[]): void; disabled: boolean; picker: RefObject<HTMLInputElement | null>;
  folderPicker: RefObject<HTMLInputElement | null>; open(): void; opened: boolean;
}) {
  function selected(event: ChangeEvent<HTMLInputElement>) {
    add(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = '';
  }
  return <>
    <button type="button" aria-label="Add files and more" title="Add files and more" className="yard-source-add-context"
      data-composer-navigation-target="add-context" aria-haspopup="dialog" aria-expanded={opened} disabled={disabled}
      onClick={open}><WorkspaceIcon name="addContext" /></button>
    <input type="file" hidden multiple ref={picker} onChange={selected} />
    <input type="file" hidden multiple ref={folderPicker} onChange={selected}
      {...{ webkitdirectory: '' } as Record<string, string>} />
  </>;
}

export function AttachmentCard({ name, file, error, retry, remove, pastedText = file?.pastedText, restoreText, preview = true, hostId = 'local' }: {
  name: string; file?: PromptAttachment; error?: string; hostId?: string; preview?: boolean; retry?(): void; remove?(): void;
  pastedText?: PastedText; restoreText?(): Promise<void>;
}) {
  const links = useContext(WorkspaceOutputLinks);
  const [opened, setOpened] = useState<OutputFile>();
  const openFile = () => {
    if (!file) return;
    const output = attachmentOutput(file);
    if (links) links.open(output); else setOpened(output);
  };
  if (file?.image && preview) return <ImageAttachment file={file} hostId={hostId} remove={remove} />;
  if (pastedText) return <PastedTextAttachment name={name} file={file} text={pastedText} error={error}
    retry={retry} remove={remove} restore={restoreText} hostId={hostId} />;
  return <span className="yard-source-attachment">
    <span className="yard-source-attachment-surface bg-surface-secondary rounded-2xl">
      <span className="yard-source-attachment-preview">
        {error ? <button type="button" className="yard-source-attachment-retry" title={error}
          aria-label={'Retry upload ' + name} onClick={retry}><RotateCw size={20} aria-hidden="true" /><span>Retry upload</span></button>
          : file ? preview ? <AttachmentThumbnail file={file} hostId={hostId} /> : <FileTypeIcon name={name} size={28} />
            : <LoaderCircle size={20} role="status" aria-label="Uploading" />}
      </span>
      <span className="yard-source-attachment-name bg-surface"><Paperclip size={12} aria-hidden="true" /><span>{name}</span></span>
      {file && <>
        <button type="button" className="yard-source-attachment-open" aria-label={'Preview ' + name} onClick={openFile} />
        <a className="yard-source-attachment-file-download" href={attachmentUrl(hostId, file.path, true, name)} download={name}
          title={'Download ' + name} aria-label={'Download ' + name}><Download size={13} aria-hidden="true" /></a>
      </>}
    </span>
    {remove && <button type="button" className="yard-source-attachment-remove" aria-label={'Remove ' + name}
      onClick={remove}><X size={12} aria-hidden="true" /></button>}
    {opened && <AttachmentPreview file={opened} hostId={hostId} close={() => setOpened(undefined)} />}
  </span>;
}

function AttachmentPreview({ file, hostId, close }: { file: OutputFile; hostId: string; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="yard-source-attachment-dialog" aria-label={'Preview ' + file.name}
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section><header><FileTypeIcon name={file.name} /><span dir="auto">{file.name}</span>
      <a href={outputFileUrl(file, 'download', hostId)} download={file.name} aria-label={'Download ' + file.name}><Download size={16} aria-hidden="true" /></a>
      <button type="button" aria-label="Close file preview" onClick={close}><X size={16} aria-hidden="true" /></button></header>
      <Suspense fallback={<p role="status">Loading…</p>}><OutputPreview file={file} hostId={hostId} /></Suspense>
    </section>
  </dialog>;
}

function PastedTextAttachment({ name, file, text, error, retry, remove, restore, hostId }: {
  name: string; file?: PromptAttachment; text: PastedText; error?: string; hostId: string;
  retry?(): void; remove?(): void; restore?(): Promise<void>;
}) {
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<string>();
  return <div className="yard-source-attachment yard-source-pasted-text" data-pasted-text-attachment="">
    <div className="yard-source-attachment-surface bg-surface-secondary rounded-2xl">
      <div className="yard-source-pasted-text-preview" dir="auto">{text.preview || <FileText size={24} aria-hidden="true" />}</div>
      <div className="yard-source-pasted-text-info">
        <FileText size={12} aria-hidden="true" /><span>{name}</span>
        {text.characterCount !== undefined && <span>{text.characterCount.toLocaleString()} characters</span>}
      </div>
      {file && <a className="yard-source-attachment-download" href={attachmentUrl(hostId, file.path, true, name)} download={name} aria-label={name} />}
      <div className="yard-source-pasted-text-actions">
        {error ? <button type="button" title={error} aria-label={'Retry upload ' + name} onClick={retry}>
          <RotateCw size={12} aria-hidden="true" />Retry upload</button> : !file && <LoaderCircle size={12} role="status" aria-label="Uploading" />}
        {restore && <button type="button" disabled={restoring || (text.characterCount ?? 0) > pastedTextRestoreLimit}
          title={(text.characterCount ?? 0) > pastedTextRestoreLimit ? 'Only text up to 25,000 characters can be moved to the composer' : undefined}
          aria-label={'Move ' + name + ' to composer'} onClick={() => {
            setRestoring(true); setFailure(undefined);
            void restore().catch(error => setFailure(error instanceof Error ? error.message : String(error)))
              .finally(() => setRestoring(false));
          }}><Undo2 size={12} aria-hidden="true" />Move to composer</button>}
      </div>
    </div>
    {remove && <button type="button" className="yard-source-attachment-remove" aria-label={'Remove ' + name} onClick={remove}>
      <X size={12} aria-hidden="true" /></button>}
    {failure && <p className="yard-source-composer-error" role="alert">{failure}</p>}
  </div>;
}

function ImageAttachment({ file, hostId, remove }: { file: PromptAttachment; hostId: string; remove?(): void }) {
  const [open, setOpen] = useState(false);
  return <div className="yard-source-image-attachment relative flex size-30.5 shrink-0 group/composer-attachment">
    <button type="button" className="composer-attachment-surface relative block size-full cursor-interaction overflow-hidden rounded-2xl bg-surface-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      aria-label={file.name} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <img src={attachmentUrl(hostId, file.path)} alt="User attachment" className="size-full object-cover" />
      <span aria-hidden="true" className="composer-attachment-surface pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-border ring-inset group-hover/composer-attachment:bg-text/5 group-hover/composer-attachment:ring-border-strong group-has-focus-visible/composer-attachment:ring-border-strong" />
    </button>
    {remove && <button type="button"
      className="absolute -top-0.5 -right-0.5 flex size-4 cursor-interaction items-center justify-center rounded-full bg-primary-solid text-primary-solid shadow-sm pointer-events-none opacity-0 ring-2 ring-surface group-focus-visible/composer-attachment:pointer-events-auto group-focus-visible/composer-attachment:opacity-100 group-hover/composer-attachment:pointer-events-auto group-hover/composer-attachment:opacity-100 group-has-focus-visible/composer-attachment:pointer-events-auto group-has-focus-visible/composer-attachment:opacity-100 hover:bg-text/80 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
      aria-label={'Remove ' + file.name} onClick={remove}>
      <WorkspaceIcon name="closeSmall" size={12} />
    </button>}
    {open && <ImagePreview image={file} hostId={hostId} close={() => setOpen(false)} />}
  </div>;
}
