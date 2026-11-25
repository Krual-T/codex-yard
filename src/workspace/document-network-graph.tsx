import { Minus, Plus, Scan } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DocumentNetworkData, NetworkDocument } from './document-network-model.ts';
import type { NetworkLayoutRequest, NetworkLayoutResult, NetworkPoint } from './document-network-layout.ts';
import { networkLabels, networkNodeRadius, type ScreenNode } from './document-network-geometry.ts';

declare const __yardDocumentNetworkWorkerUrl: string;
type Point = { x: number; y: number };
type Camera = Point & { zoom: number };
type Drag = Point & { origin: Point; path?: string; moved: boolean; pointerId: number };
const clampZoom = (zoom: number) => Math.max(0.03, Math.min(8, zoom));

export default function NetworkGraph(props: {
  documents: NetworkDocument[]; edges: DocumentNetworkData['edges']; visiblePaths: Set<string>; selected?: string;
  select(path?: string): void; open(path: string): void; colors: Map<string, string>;
  labels: boolean; arrows: boolean; nodeSize: number; linkWidth: number; linkDistance: number;
}) {
  const { documents, edges, visiblePaths, nodeSize, linkDistance } = props;
  const frame = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), tooltip = useRef<HTMLDivElement>(null), zoomValue = useRef<HTMLSpanElement>(null);
  const descriptionId = useId();
  const [status, setStatus] = useState<'calculating' | 'ready' | 'failed'>('calculating'), [fault, setFault] = useState(''), [retry, setRetry] = useState(0);
  const latest = useRef(props); latest.current = props;
  const state = useRef({ width: 680, height: 420, camera: { x: 0, y: 0, zoom: 1 } as Camera, baseZoom: 1, interacted: false,
    positions: new Map<string, Point>(), overrides: new Map<string, Point>(), screen: [] as ScreenNode[], hover: undefined as string | undefined,
    drag: undefined as Drag | undefined, animation: 0, request: 0, ready: false, elapsed: 0 });
  const paint = useRef<() => void>(() => {});
  const schedule = useCallback(() => {
    if (!state.current.animation) state.current.animation = requestAnimationFrame(() => { state.current.animation = 0; paint.current(); });
  }, []);
  const fit = useCallback(() => {
    const current = state.current, paths = latest.current.visiblePaths;
    const points = [...current.positions].filter(([path]) => paths.has(path)).map(([, point]) => point);
    if (!points.length) return;
    const minX = Math.min(...points.map(point => point.x)), maxX = Math.max(...points.map(point => point.x));
    const minY = Math.min(...points.map(point => point.y)), maxY = Math.max(...points.map(point => point.y));
    const zoom = clampZoom(Math.min(1.4, Math.max(60, current.width - 110) / Math.max(100, maxX - minX + 40),
      Math.max(60, current.height - 90) / Math.max(100, maxY - minY + 40)));
    current.camera = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom };
    current.baseZoom = zoom; schedule();
  }, [schedule]);
  const degrees = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of edges) for (const path of [edge.source, edge.target]) counts.set(path, (counts.get(path) ?? 0) + 1);
    return counts;
  }, [edges]);
  const derived = useRef(degrees); derived.current = degrees;

  paint.current = () => {
    const element = canvas.current, shell = frame.current;
    if (!element || !shell) return;
    const context = element.getContext('2d');
    if (!context) return;
    const current = state.current, options = latest.current;
    const ratio = Math.min(2, window.devicePixelRatio || 1), { width, height, camera } = current;
    if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
      element.width = Math.round(width * ratio); element.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, width, height);
    const style = getComputedStyle(shell);
    const accent = style.getPropertyValue('--network-accent').trim(), normal = style.getPropertyValue('--network-node').trim();
    const line = style.getPropertyValue('--network-line').trim(), text = style.getPropertyValue('--color-text-secondary').trim();
    const background = style.getPropertyValue('--color-surface').trim();
    const highlight = [current.hover, options.selected].find(path => path && options.visiblePaths.has(path));
    const related = new Set(highlight ? [highlight] : []);
    if (highlight) for (const edge of options.edges) {
      if (edge.source === highlight) related.add(edge.target);
      if (edge.target === highlight) related.add(edge.source);
    }
    const nodes: ScreenNode[] = [];
    for (const document of options.documents) {
      if (!options.visiblePaths.has(document.path)) continue;
      const point = current.positions.get(document.path);
      if (!point) continue;
      const degree = derived.current.get(document.path) ?? 0;
      nodes.push({ path: document.path, title: document.title, x: (point.x - camera.x) * camera.zoom + width / 2,
        y: (point.y - camera.y) * camera.zoom + height / 2, radius: Math.max(1.35, Math.min(16, networkNodeRadius(degree, options.nodeSize) * camera.zoom)),
        priority: degree + (related.has(document.path) ? 10_000 : 0) });
    }
    current.screen = nodes;
    const byPath = new Map(nodes.map(node => [node.path, node]));
    let drawnEdges = 0;
    for (const edge of options.edges) {
      const source = byPath.get(edge.source), target = byPath.get(edge.target);
      if (!source || !target) continue;
      const active = edge.source === highlight || edge.target === highlight;
      const navigation = edge.kinds.every(kind => kind === 'navigation');
      context.strokeStyle = active ? accent : line;
      context.globalAlpha = highlight ? active ? 0.8 : 0.07 : navigation ? 0.16 : 0.3;
      context.lineWidth = options.linkWidth * (active ? 1.1 : navigation ? 0.55 : 0.7);
      context.beginPath(); context.moveTo(source.x, source.y); context.lineTo(target.x, target.y); context.stroke();
      if (options.arrows && (active || camera.zoom > current.baseZoom * 1.8)) {
        const angle = Math.atan2(target.y - source.y, target.x - source.x), distance = target.radius + 3;
        const x = target.x - Math.cos(angle) * distance, y = target.y - Math.sin(angle) * distance;
        context.beginPath(); context.moveTo(x - Math.cos(angle - 0.5) * 5, y - Math.sin(angle - 0.5) * 5);
        context.lineTo(x, y); context.lineTo(x - Math.cos(angle + 0.5) * 5, y - Math.sin(angle + 0.5) * 5); context.stroke();
      }
      drawnEdges++;
    }
    for (const node of nodes) {
      if (node.x + node.radius < 0 || node.y + node.radius < 0 || node.x - node.radius > width || node.y - node.radius > height) continue;
      context.globalAlpha = highlight && !related.has(node.path) ? 0.22 : 1;
      context.fillStyle = node.path === highlight ? accent : options.colors.get(node.path) ?? normal;
      context.beginPath(); context.arc(node.x, node.y, node.radius, 0, Math.PI * 2); context.fill();
      if (node.path === options.selected) {
        context.globalAlpha = 0.65; context.strokeStyle = accent; context.lineWidth = 1.5;
        context.beginPath(); context.arc(node.x, node.y, node.radius + 4, 0, Math.PI * 2); context.stroke();
      }
    }
    context.globalAlpha = 1; context.font = '12px ' + style.fontFamily; context.textBaseline = 'middle';
    const placed = options.labels ? networkLabels(nodes, width, height,
      value => context.measureText(value).width, highlight) : [];
    for (const label of placed) {
      if (highlight && !related.has(label.path)) continue;
      context.globalAlpha = 0.94; context.fillStyle = background; context.fillRect(label.x, label.y, label.width, label.height);
      context.globalAlpha = 1; context.fillStyle = label.path === highlight ? accent : text;
      context.fillText(label.text, label.x + 4, label.y + label.height / 2);
    }
    element.dataset.nodes = String(nodes.length); element.dataset.edges = String(drawnEdges); element.dataset.labels = String(placed.length);
    element.dataset.layout = current.ready ? 'ready' : 'calculating'; element.dataset.layoutMs = String(Math.round(current.elapsed));
    if (zoomValue.current) zoomValue.current.textContent = Math.round(camera.zoom / current.baseZoom * 100) + '%';
  };

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width && entry.contentRect.height) {
        state.current.width = entry.contentRect.width; state.current.height = entry.contentRect.height;
        if (!state.current.interacted) fit(); else schedule();
      }
    });
    observer.observe(element);
    return () => { observer.disconnect(); cancelAnimationFrame(state.current.animation); state.current.animation = 0; };
  }, [fit, schedule]);
  useEffect(() => {
    setStatus('calculating'); setFault(''); state.current.ready = false;
    const id = ++state.current.request;
    const paths = documents.map(document => document.path).sort();
    let worker: Worker;
    const fail = (message: string) => { setStatus('failed'); setFault(message); };
    try { worker = new Worker(__yardDocumentNetworkWorkerUrl, { type: 'module' }); }
    catch (error) { fail(String(error)); return; }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    worker.onmessage = ({ data }: MessageEvent<NetworkLayoutResult>) => {
      if (data.id !== state.current.request) return;
      if (data.error) { fail(data.error); return; }
      if (!reduced || data.done) {
        state.current.positions = new Map(paths.map((path, index) => [path, state.current.overrides.get(path) ?? { x: data.positions[index * 2]!, y: data.positions[index * 2 + 1]! }]));
        state.current.ready = data.done; state.current.elapsed = data.elapsedMs;
        if (!state.current.interacted) fit(); else schedule();
      }
      if (data.done) setStatus('ready');
    };
    worker.onerror = event => { event.preventDefault(); fail('布局计算失败，请重试。'); };
    const positions: NetworkPoint[] = [...state.current.positions].map(([path, point]) => ({ path, ...point }));
    const request: NetworkLayoutRequest = { id, paths, edges, linkDistance, nodeSize, positions };
    worker.postMessage(request);
    return () => { worker.terminate(); state.current.request++; };
  }, [documents, edges, linkDistance, nodeSize, retry, fit, schedule]);
  useEffect(() => { schedule(); }, [props.selected, props.labels, props.arrows, props.colors, props.linkWidth, schedule]);
  useEffect(() => { if (!state.current.interacted) fit(); else schedule(); }, [visiblePaths, fit, schedule]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect(), current = state.current;
      const x = event.clientX - bounds.left - current.width / 2, y = event.clientY - bounds.top - current.height / 2;
      const zoom = clampZoom(current.camera.zoom * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.035 : 0.002)));
      current.camera.x += x / current.camera.zoom - x / zoom; current.camera.y += y / current.camera.zoom - y / zoom;
      current.camera.zoom = zoom; current.interacted = true; schedule();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    document.fonts.addEventListener('loadingdone', schedule);
    return () => { element.removeEventListener('wheel', wheel); theme.disconnect(); document.fonts.removeEventListener('loadingdone', schedule); };
  }, [schedule]);
  function zoom(factor: number) { state.current.camera.zoom = clampZoom(state.current.camera.zoom * factor); state.current.interacted = true; schedule(); }
  function hit(x: number, y: number) {
    let best: ScreenNode | undefined, distance = Infinity;
    for (const node of state.current.screen) {
      const next = Math.hypot(node.x - x, node.y - y);
      if (next < Math.max(7, node.radius + 3) && next < distance) { best = node; distance = next; }
    }
    return best;
  }
  return <div className="yard-network-canvas" ref={frame} role="group" aria-label="文档关系图" tabIndex={0} aria-describedby={descriptionId}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      const directions: Record<string, [number, number]> = { ArrowLeft: [-30, 0], ArrowRight: [30, 0], ArrowUp: [0, -30], ArrowDown: [0, 30] };
      const direction = directions[event.key];
      if (direction) { event.preventDefault(); state.current.camera.x += direction[0] / state.current.camera.zoom;
        state.current.camera.y += direction[1] / state.current.camera.zoom; state.current.interacted = true; schedule(); }
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.25); }
      if (event.key === '-') { event.preventDefault(); zoom(0.8); }
      if (event.key === 'Home') { event.preventDefault(); state.current.interacted = false; fit(); }
      if (event.key === 'Enter' && props.selected) { event.preventDefault(); props.open(props.selected); }
      if (event.key === 'Escape') props.select(undefined);
      if (event.key === '[' || event.key === ']') {
        event.preventDefault(); const paths = [...visiblePaths]; const index = paths.indexOf(props.selected ?? '');
        props.select(paths[(index + (event.key === ']' ? 1 : -1) + paths.length) % paths.length]);
      }
    }}>
    <p id={descriptionId} className="yard-network-sr-only">拖动节点调整位置，拖动空白处平移，滚轮或加减键缩放，Home适应窗口。方括号键选择文档，Enter打开。也可使用设置中的文档列表。</p>
    <canvas ref={canvas} className="yard-source-network-graph" aria-hidden="true"
      onPointerDown={event => {
        if (event.button !== 0) return;
        frame.current?.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId);
        const bounds = event.currentTarget.getBoundingClientRect(), current = state.current;
        const node = hit(event.clientX - bounds.left, event.clientY - bounds.top);
        current.drag = { x: event.clientX, y: event.clientY, origin: node ? { ...current.positions.get(node.path)! } : { ...current.camera },
          path: node?.path, moved: false, pointerId: event.pointerId };
      }} onPointerMove={event => {
        const current = state.current, drag = current.drag;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (!drag) {
          const node = hit(event.clientX - bounds.left, event.clientY - bounds.top);
          if (current.hover !== node?.path) { current.hover = node?.path; schedule(); }
          event.currentTarget.style.cursor = node ? 'pointer' : 'grab';
          if (tooltip.current) {
            tooltip.current.hidden = !node;
            tooltip.current.textContent = node ? node.title : '';
            tooltip.current.style.left = Math.min(current.width - 170, Math.max(8, event.clientX - bounds.left + 14)) + 'px';
            tooltip.current.style.top = Math.max(8, event.clientY - bounds.top - 38) + 'px';
          }
          return;
        }
        if (drag.pointerId !== event.pointerId) return;
        const x = event.clientX - drag.x, y = event.clientY - drag.y;
        if (Math.hypot(x, y) > 3) drag.moved = true;
        if (!drag.moved) return;
        current.interacted = true;
        if (drag.path) {
          const point = { x: drag.origin.x + x / current.camera.zoom, y: drag.origin.y + y / current.camera.zoom };
          current.positions.set(drag.path, point); current.overrides.set(drag.path, point);
        } else { current.camera.x = drag.origin.x - x / current.camera.zoom; current.camera.y = drag.origin.y - y / current.camera.zoom; }
        schedule();
      }} onPointerUp={event => {
        const drag = state.current.drag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.moved) props.select(drag.path);
        state.current.drag = undefined;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }} onPointerCancel={() => { state.current.drag = undefined; }} onLostPointerCapture={() => { state.current.drag = undefined; }}
      onPointerLeave={() => { state.current.hover = undefined; if (tooltip.current) tooltip.current.hidden = true; schedule(); }}
      onDoubleClick={event => { const bounds = event.currentTarget.getBoundingClientRect(); const node = hit(event.clientX - bounds.left, event.clientY - bounds.top); if (node) props.open(node.path); }} />
    <div className="yard-network-hover" ref={tooltip} hidden />
    {status === 'calculating' && <p className="yard-network-layout-status" role="status">正在整理布局…</p>}
    {status === 'failed' && <div className="yard-network-layout-status" role="alert"><p>{fault}</p>
      <button type="button" onClick={() => setRetry(value => value + 1)}>重新计算布局</button><p>仍可使用文档列表。</p></div>}
    <div className="yard-network-zoom" role="group" aria-label="关系图缩放">
      <button type="button" aria-label="放大关系图" title="放大" onClick={() => zoom(1.25)}><Plus size={15} /></button>
      <button type="button" aria-label="缩小关系图" title="缩小" onClick={() => zoom(0.8)}><Minus size={15} /></button>
      <button type="button" aria-label="重置关系图" title="适应窗口" onClick={() => { state.current.interacted = false; fit(); }}><Scan size={15} /></button>
    </div>
    <span className="yard-network-zoom-value" aria-label="缩放比例" ref={zoomValue}>100%</span>
  </div>;
}
