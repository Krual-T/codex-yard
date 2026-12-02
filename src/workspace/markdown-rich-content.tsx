import { CodeXml, Download, Ellipsis, Maximize2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { writeClipboardText } from '../native/browser-clipboard.ts';
import { ImagePreview } from './conversation-images.tsx';
import './mermaid-block.css';

declare const __yardMermaidUrl: string;
declare const __yardKatexUrl: string;
declare const __yardKatexCss: string;
type MermaidRenderer = typeof import('./mermaid-renderer.ts');

export { VisualizationFrame as HtmlCodePreview } from './visualization-frame.tsx';

const diagramFile = 'mermaid-diagram.png';
const menuWidth = 160;
const menuHeight = 66;

function diagramImage(svg: SVGSVGElement) {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const viewBox = svg.viewBox.baseVal;
  const width = Math.ceil(viewBox.width || svg.width.baseVal.value);
  const height = Math.ceil(viewBox.height || svg.height.baseVal.value);
  if (width <= 0 || height <= 0) throw new Error('The diagram has no image dimensions');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  const xml = new XMLSerializer().serializeToString(clone);
  return { width, height, url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml) };
}

async function makeDiagramPng({ width, height, url }: ReturnType<typeof diagramImage>) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.min(2, 4096 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

/** Mermaid sanitizes SVG in strict mode. Render off-screen so
 * an obsolete async render can never append nodes into the active diagram. */
export function MermaidDiagram({ code, fallback }: { code: string; fallback: ReactNode }) {
  const id = 'yard-mermaid-' + useId().replace(/[^a-z\d_-]/gi, '');
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const readTheme = (): 'dark' | 'default' => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
  const [theme, setTheme] = useState(readTheme);
  const [result, setResult] = useState<{ code: string; theme: string; svg?: string }>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewImage, setPreviewImage] = useState<ReturnType<typeof diagramImage>>();
  const [status, setStatus] = useState('');
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let current = true;
    const staging = document.createElement('div');
    staging.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden';
    document.body.append(staging);
    void (import(__yardMermaidUrl) as Promise<MermaidRenderer>)
      .then(({ renderDiagram }) => renderDiagram(id, code, theme === 'dark', staging))
      .then(({ svg }) => { if (current) setResult({ code, theme, svg }); }, () => {
      if (current) setResult({ code, theme });
    }).finally(() => staging.remove());
    return () => { current = false; };
  }, [code, id, theme]);
  const latest = result?.code === code && result.theme === theme ? result : undefined;
  if (latest && !latest.svg) return <><span role="status" className="sr-only">Unable to render this diagram</span>{fallback}</>;

  function expand() {
    const target = viewport.current;
    const svg = target?.querySelector('svg');
    if (!svg) return;
    try { setPreviewImage(diagramImage(svg)); }
    catch { setStatus('Unable to open diagram'); }
  }

  async function download(source: ReturnType<typeof diagramImage> | undefined = previewImage) {
    const target = viewport.current;
    const svg = target?.querySelector('svg');
    if (!target || (!svg && !source) || busy) return;
    setBusy(true);
    setStatus('');
    try {
      const url = await makeDiagramPng(source ?? diagramImage(svg!));
      if (!target.isConnected) return;
      const link = document.createElement('a');
      link.href = url;
      link.download = diagramFile;
      link.click();
    } catch { if (target.isConnected) setStatus('Unable to export diagram'); }
    finally { setBusy(false); }
  }

  return <div className="yard-mermaid-block" data-mermaid-block="true">
    <div className="yard-mermaid-preview">
      {latest?.svg ? <div ref={viewport} className="yard-source-mermaid" role="img" aria-label="Mermaid diagram"
        dangerouslySetInnerHTML={{ __html: latest.svg }} /> : <span role="status" className="sr-only">Rendering diagram</span>}
    </div>
    {latest?.svg && <div className="yard-mermaid-actions" data-mermaid-actions="true" data-open={menuOpen}>
      <button type="button" aria-label="Diagram options" title="Diagram options" aria-haspopup="menu" aria-expanded={menuOpen}
        popoverTarget={menuId} onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (menu.current) {
            menu.current.style.left = Math.max(8, Math.min(innerWidth - menuWidth - 8, rect.right - menuWidth)) + 'px';
            menu.current.style.top = (rect.bottom + menuHeight + 12 < innerHeight
              ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4)) + 'px';
          }
        }}><Ellipsis size={16} aria-hidden="true" /></button>
      <button type="button" aria-label="Expand diagram" title="Expand diagram" onClick={expand}><Maximize2 size={14} aria-hidden="true" /></button>
      <div id={menuId} ref={menu} popover="auto" role="menu" aria-label="Diagram options" className="yard-mermaid-menu"
        onToggle={event => {
          const open = event.newState === 'open';
          setMenuOpen(open);
          if (open) event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        }}
        onKeyDown={event => {
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : event.key === 'ArrowDown' ? (index + 1) % items.length
            : event.key === 'ArrowUp' ? (index + items.length - 1) % items.length : undefined;
          if (next !== undefined) { event.preventDefault(); items[next]?.focus(); }
        }}>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
          menu.current?.hidePopover();
          setStatus('');
          void writeClipboardText(code).then(() => setStatus('Copied'), () => setStatus('Copy failed'));
        }}><CodeXml size={14} aria-hidden="true" />Copy as code</button>
        <button type="button" role="menuitem" tabIndex={-1} disabled={busy} onClick={() => {
          menu.current?.hidePopover();
          void download();
        }}><Download size={14} aria-hidden="true" />Download image</button>
      </div>
    </div>}
    <span role="status" className="sr-only">{status}</span>
    {previewImage && createPortal(<ImagePreview image={{ url: previewImage.url, name: diagramFile }} label="Mermaid diagram" hostId="local"
      variant="diagram" onDownload={() => void download(previewImage)} close={() => setPreviewImage(undefined)} />, document.body)}
  </div>;
}

type Katex = typeof import('katex').default;
let katex: Promise<Katex> | undefined;
function loadKatex() {
  if (!document.querySelector('link[data-yard-katex]')) {
    const style = document.createElement('link');
    style.rel = 'stylesheet'; style.href = __yardKatexCss; style.dataset.yardKatex = '';
    document.head.append(style);
  }
  return katex ??= (import(__yardKatexUrl) as Promise<typeof import('katex')>).then(module => module.default);
}

export function MathFormula({ text, display }: { text: string; display: boolean }) {
  const [engine, setEngine] = useState<Katex>();
  useEffect(() => {
    let current = true;
    void loadKatex().then(value => { if (current) setEngine(value); }).catch(() => {});
    return () => { current = false; };
  }, []);
  let html: string | undefined;
  try { html = engine?.renderToString(text, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore' }); }
  catch { /* Invalid input stays readable as source. */ }
  const props = { 'data-math-source': text, 'data-math-display': String(display),
    ...(html ? { dangerouslySetInnerHTML: { __html: html } } : { children: text }) };
  return display ? <div className="yard-source-math" {...props} /> : <span {...props} />;
}
