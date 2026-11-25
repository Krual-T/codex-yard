import { useEffect, useState } from 'react';
import { webRendererPrefix } from '../native/visualizations.ts';
import type { PromptAttachment } from './composer-input.ts';
import { outputFileUrl } from './output-types.ts';
import { FileTypeIcon } from './file-type-icon.tsx';

type ThumbnailResult = { dataUrl: string | null; reason?: string };
interface PortableThumbnail {
  renderPortableAttachmentThumbnail(options: { importKind: string; signal: AbortSignal;
    readBytes(signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> }): Promise<ThumbnailResult>;
}
const ready = new Map<string, string>();
const importKind = (name: string) => /\.(pdf|docx|xlsx|xlsm|pptx|csv|tsv)$/i.exec(name)?.[1]?.toLowerCase().replace('xlsm', 'xlsx');

/** The checked-in portable worker needs only bytes, fonts and canvas support.
 * Reading keeps the selected local/SSH host and the renderer's 40 MiB bound. */
export function AttachmentThumbnail({ file, hostId }: { file: PromptAttachment; hostId: string }) {
  const key = hostId + '\0' + file.path;
  const kind = importKind(file.name);
  const [result, setResult] = useState<{ key: string; url?: string; fallback?: boolean }>(() => ({ key, url: ready.get(key) }));
  const state = result.key === key ? result : { key, url: ready.get(key) };
  useEffect(() => {
    if (!kind || ready.has(key)) return;
    const controller = new AbortController();
    void (import(webRendererPrefix + '/assets/portable-attachment-thumbnail-8453616c6dfd.js') as Promise<PortableThumbnail>)
      .then(module => module.renderPortableAttachmentThumbnail({ importKind: kind, signal: controller.signal,
        readBytes: async signal => {
          const response = await fetch(outputFileUrl({ ...file, preview: 'office' }, 'content', hostId, 40 * 1024 * 1024),
            { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
          if (!response.ok) throw new Error('Thumbnail unavailable');
          return new Uint8Array(await response.arrayBuffer());
        } }))
      .then(value => {
        if (controller.signal.aborted) return;
        if (value.dataUrl) {
          // Retain a small in-memory image cache, never source document bytes.
          if (ready.size >= 64) ready.delete(ready.keys().next().value!);
          ready.set(key, value.dataUrl);
        }
        setResult({ key, ...(value.dataUrl ? { url: value.dataUrl } : { fallback: true }) });
      }).catch(() => { if (!controller.signal.aborted) setResult({ key, fallback: true }); });
    return () => controller.abort();
  }, [key, kind, file.path, file.name, hostId]);
  if (state.url) return <img className="yard-source-attachment-thumbnail" src={state.url} alt="" data-thumbnail-state="ready" />;
  return <span className="yard-source-attachment-thumbnail-fallback" data-thumbnail-state={kind && !state.fallback ? 'loading' : 'fallback'}
    aria-busy={kind && !state.fallback || undefined}><FileTypeIcon name={file.name} size={28} /></span>;
}
