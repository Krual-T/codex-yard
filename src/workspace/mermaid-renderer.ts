import elkLayouts from '@mermaid-js/layout-elk';
import mermaid from 'mermaid';

const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const layoutName = 'yard-flowchart';
const rectangular = new Set(['rect', 'rounded', 'squareRect', 'rectangle', 'process', 'proc', 'roundedRect', 'event']);
const decisions = new Set(['diamond', 'diam', 'decision', 'question']);

const renderOptions = { startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true } as const;

function styleFlowchart(svg: SVGElement) {
  const edges = svg.querySelector('g.edges');
  const nodes = svg.querySelector('g.nodes');
  // Paint links and their labels above node borders, in that order.
  if (edges && nodes && edges.parentElement === nodes.parentElement) edges.before(nodes);

  const radius = 4.5 / Math.SQRT2;
  for (const marker of svg.querySelectorAll<SVGMarkerElement>('marker[id$="-pointStart"], marker[id$="-pointEnd"]')) {
    const direction = marker.id.endsWith('-pointStart') ? -1 : 1;
    marker.setAttribute('viewBox', '-5 -5 10 10');
    marker.setAttribute('refX', '0');
    marker.setAttribute('refY', '0');
    marker.setAttribute('markerWidth', '10');
    marker.setAttribute('markerHeight', '10');
    const tip = direction * 4;
    const wing = direction * (4 - radius);
    const shape = marker.querySelector('path');
    shape?.setAttribute('d', `M 0 0 L ${tip} 0 M ${wing} ${-radius} L ${tip} 0 L ${wing} ${radius}`);
    if (shape) shape.style.strokeDasharray = 'none';
  }
  for (const path of svg.querySelectorAll<SVGPathElement>('path.flowchart-link[data-edge]')) {
    const insetStart = path.getAttribute('marker-start')?.endsWith('-pointStart)');
    const insetEnd = path.getAttribute('marker-end')?.endsWith('-pointEnd)');
    if (!insetStart && !insetEnd) continue;
    // ELK paints its own edges. Inset single straight segments without changing routed curves.
    const straight = /^M([+\d.eE-]+),([+\d.eE-]+)L([+\d.eE-]+),([+\d.eE-]+)$/.exec(path.getAttribute('d') ?? '');
    if (!straight) continue;
    const [x, y, endX, endY] = straight.slice(1).map(Number) as [number, number, number, number];
    const dx = endX - x;
    const dy = endY - y;
    const length = Math.hypot(dx, dy);
    if (!(length > 8)) continue;
    const inset = Math.min(8, length / 2 - 4) / length;
    const start = insetStart ? inset : 0;
    const end = insetEnd ? inset : 0;
    path.setAttribute('d', `M${x + dx * start},${y + dy * start}L${endX - dx * end},${endY - dy * end}`);
  }
}

mermaid.initialize(renderOptions);
mermaid.registerLayoutLoaders([{
  name: layoutName,
  loader: async () => {
    const elk = await elkLayouts[0]!.loader();
    return {
      async render(data, svg, helpers, options) {
        for (const node of data.nodes) {
          if (node.isGroup || !node.shape) continue;
          if (decisions.has(node.shape)) {
            node.shape = 'rect';
            node.cssClasses = [node.cssClasses, 'yard-flowchart-decision'].filter(Boolean).join(' ');
          }
          if (rectangular.has(node.shape)) {
            node.shape = 'rect';
            node.padding = 16;
            node.labelPaddingX = 36;
            node.height = Math.max(node.height ?? 0, 60);
          }
        }
        await elk.render(data, svg, helpers, options);
        const element = svg.node();
        if (element) styleFlowchart(element);
      },
    };
  },
}]);

function flowchartTheme(dark: boolean) {
  const foreground = dark ? '#dfdfdf' : '#1a1c1f';
  const node = dark ? '#0d273f' : '#e5f2ff';
  const text = dark ? '#83c3ff' : '#339cff';
  const border = dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.1)';
  const line = dark ? 'rgba(255, 255, 255, 0.498)' : 'rgba(26, 28, 31, 0.494)';
  const surface = dark ? '#181818' : '#ffffff';
  return {
    variables: {
      darkMode: dark, fontFamily, fontSize: '14px', background: 'transparent',
      primaryColor: node, primaryTextColor: foreground, primaryBorderColor: text,
      textColor: foreground, lineColor: line, edgeLabelBackground: surface,
    },
    css: `
      .node text, .edgeLabels text { fill: ${text}; font-weight: 600; }
      .node text { font-size: 14px; }
      .edgeLabels text { font-size: 13px; }
      .node tspan, .edgeLabels tspan { font-weight: 600; }
      .node :is(rect, circle, ellipse, polygon, path) { fill: ${node}; stroke: ${border}; stroke-width: 1px; }
      .node rect { rx: 16px; ry: 16px; }
      .node.yard-flowchart-decision .label-container { fill: ${surface}; stroke: ${text}; stroke-dasharray: 2 2; }
      .edgeLabel .label rect { opacity: 1; rx: 13px; ry: 13px; fill: ${surface}; stroke: ${text}; }
      .flowchart-link[data-edge] { stroke: ${line}; stroke-width: 1px; stroke-linecap: round; stroke-linejoin: round; }
      .marker { fill: ${line}; stroke: ${line}; }
      :is(marker[id$="-pointStart"], marker[id$="-pointEnd"]) path {
        fill: none;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
    `,
  };
}

let rendered: Promise<unknown> = Promise.resolve();
export function renderDiagram(id: string, code: string, dark: boolean, staging: Element) {
  // Mermaid's site config is shared, so set it in the same queue as rendering.
  const next = rendered.then(() => {
    const theme = mermaid.detectType(code).startsWith('flowchart') ? flowchartTheme(dark) : undefined;
    mermaid.initialize({
      ...renderOptions, fontFamily, fontSize: 14,
      ...(theme ? {
        theme: 'base', layout: layoutName, htmlLabels: false, themeVariables: theme.variables, themeCSS: theme.css,
        flowchart: { useMaxWidth: false },
      } : { theme: dark ? 'dark' : 'default' }),
    });
    return mermaid.render(id, code, staging);
  });
  rendered = next.catch(() => {});
  return next;
}
