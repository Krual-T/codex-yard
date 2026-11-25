export type ScreenNode = { path: string; title: string; x: number; y: number; radius: number; priority: number };
export type NetworkLabel = { path: string; text: string; x: number; y: number; width: number; height: number };
export const networkNodeRadius = (degree: number, size = 1) => (2.8 + Math.min(4.2, Math.log2(degree + 1) * 0.65)) * size;

/** Labels stay in screen pixels and avoid both circles and previously placed text. */
export function networkLabels(nodes: ScreenNode[], width: number, height: number, measure: (text: string) => number, highlight?: string) {
  const labels: NetworkLabel[] = [];
  const grid = new Map<string, ScreenNode[]>(), cellSize = 40;
  for (const node of nodes) {
    const key = Math.floor(node.x / cellSize) + ':' + Math.floor(node.y / cellSize);
    const cell = grid.get(key) ?? []; cell.push(node); grid.set(key, cell);
  }
  for (const node of [...nodes].sort((a, b) => Number(b.path === highlight) - Number(a.path === highlight) || b.priority - a.priority || a.path.localeCompare(b.path))) {
    if (node.radius < 2.2 && node.priority < 3 && node.path !== highlight) continue;
    if (labels.length >= Math.max(8, Math.min(48, Math.floor(width * height / 12_000)))) break;
    const text = Array.from(node.title).length > 28 ? Array.from(node.title).slice(0, 27).join('') + '…' : node.title;
    const labelWidth = measure(text) + 8, labelHeight = 18;
    const candidates = [
      { x: node.x + node.radius + 5, y: node.y - labelHeight / 2 },
      { x: node.x - labelWidth / 2, y: node.y + node.radius + 5 },
      { x: node.x - labelWidth - node.radius - 5, y: node.y - labelHeight / 2 },
      { x: node.x - labelWidth / 2, y: node.y - node.radius - labelHeight - 5 },
    ];
    for (const box of candidates) {
      const right = box.x + labelWidth, bottom = box.y + labelHeight;
      if (box.x < 4 || box.y < 4 || right > width - 4 || bottom > height - 4) continue;
      if (labels.some(label => box.x < label.x + label.width + 4 && right + 4 > label.x && box.y < label.y + label.height + 3 && bottom + 3 > label.y)) continue;
      let collision = false;
      for (let x = Math.floor((box.x - 20) / cellSize); x <= Math.floor((right + 20) / cellSize) && !collision; x++) {
        for (let y = Math.floor((box.y - 20) / cellSize); y <= Math.floor((bottom + 20) / cellSize) && !collision; y++) {
          collision = (grid.get(x + ':' + y) ?? []).some(other => other.path !== node.path &&
            Math.hypot(other.x - Math.max(box.x, Math.min(right, other.x)), other.y - Math.max(box.y, Math.min(bottom, other.y))) < other.radius + 3);
        }
      }
      if (collision) continue;
      labels.push({ path: node.path, text, ...box, width: labelWidth, height: labelHeight }); break;
    }
  }
  return labels;
}
