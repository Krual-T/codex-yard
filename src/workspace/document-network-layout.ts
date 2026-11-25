import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import type { NetworkEdge } from './document-network-model.ts';
import { networkNodeRadius } from './document-network-geometry.ts';

export type NetworkPoint = { path: string; x: number; y: number };
export type NetworkLayoutRequest = { id: number; paths: string[]; edges: NetworkEdge[]; linkDistance: number; nodeSize: number; positions?: NetworkPoint[] };
export type NetworkLayoutResult = { id: number; positions: Float32Array; done: boolean; elapsedMs: number; error?: string };
type Node = SimulationNodeDatum & NetworkPoint & { radius: number };

/** World coordinates survive filtering and resizing; only the camera fits the viewport. */
export function networkSimulation(input: Omit<NetworkLayoutRequest, 'id'>) {
  const degrees = new Map<string, number>();
  for (const edge of input.edges) for (const path of [edge.source, edge.target]) degrees.set(path, (degrees.get(path) ?? 0) + 1);
  const previous = new Map(input.positions?.map(node => [node.path, node]));
  const nodes: Node[] = input.paths.map((path, index) => ({ path,
    x: previous.get(path)?.x ?? Math.cos(index * 2.399963) * Math.sqrt(index + 1) * 22,
    y: previous.get(path)?.y ?? Math.sin(index * 2.399963) * Math.sqrt(index + 1) * 22,
    radius: networkNodeRadius(degrees.get(path) ?? 0, input.nodeSize) }));
  const paths = new Set(input.paths);
  const links = input.edges.filter(edge => paths.has(edge.source) && paths.has(edge.target)).map(edge => ({ ...edge }));
  const simulation = forceSimulation(nodes).stop().alphaDecay(0.032).velocityDecay(0.4)
    .force('charge', forceManyBody<Node>().strength(-90).theta(0.9).distanceMax(1800))
    .force('link', forceLink<Node, typeof links[number]>(links).id(node => node.path)
      .distance(edge => input.linkDistance * (edge.kinds.every(kind => kind === 'navigation') ? 1.25 : 1))
      .strength(edge => edge.kinds.every(kind => kind === 'navigation') ? 0.035 : 0.16))
    .force('collision', forceCollide<Node>().radius(node => node.radius + 9).iterations(3))
    .force('x', forceX<Node>(0).strength(0.004)).force('y', forceY<Node>(0).strength(0.004))
    .force('center', forceCenter(0, 0));
  return { nodes, simulation };
}
