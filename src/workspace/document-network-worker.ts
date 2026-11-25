import { networkSimulation, type NetworkLayoutRequest, type NetworkLayoutResult } from './document-network-layout.ts';
import { buildDocumentNetwork, type DocumentNetworkData, type NetworkIndexInput } from './document-network-model.ts';

/*!
 * d3-force, d3-dispatch, d3-quadtree and d3-timer
 * Copyright 2010-2021 Mike Bostock
 * Permission to use, copy, modify, and/or distribute this software for any purpose
 * with or without fee is hereby granted, provided that the above copyright notice
 * and this permission notice appear in all copies.
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
 * FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 * OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 * THIS SOFTWARE.
 */

type IndexResult = { type: 'index'; data?: DocumentNetworkData; error?: string };
const worker = self as unknown as { onmessage: (event: MessageEvent<NetworkLayoutRequest | { type: 'index'; input: NetworkIndexInput }>) => void;
  postMessage(value: NetworkLayoutResult | IndexResult, transfer?: Transferable[]): void };
let timer: ReturnType<typeof setTimeout> | undefined;
worker.onmessage = ({ data }) => {
  clearTimeout(timer);
  if ('type' in data) {
    try { worker.postMessage({ type: 'index', data: buildDocumentNetwork(data.input) }); }
    catch (error) { worker.postMessage({ type: 'index', error: error instanceof Error ? error.message : String(error) }); }
    return;
  }
  const { id } = data, started = performance.now();
  try {
    const { nodes, simulation } = networkSimulation(data);
    let ticks = 0;
    function step() {
      simulation.tick(12); ticks += 12;
      const done = ticks >= 216;
      if (done || ticks === 12 || ticks % 48 === 0) {
        const positions = new Float32Array(nodes.length * 2);
        nodes.forEach((node, index) => { positions[index * 2] = node.x; positions[index * 2 + 1] = node.y; });
        worker.postMessage({ id, positions, done, elapsedMs: performance.now() - started }, [positions.buffer]);
      }
      if (!done) timer = setTimeout(step, 0);
    }
    step();
  } catch (error) {
    worker.postMessage({ id, positions: new Float32Array(), done: true, elapsedMs: performance.now() - started,
      error: error instanceof Error ? error.message : String(error) });
  }
};
