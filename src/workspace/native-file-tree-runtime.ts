// Build only the pinned App's standalone tree model, without its application shell.
// @ts-expect-error The upstream snapshot ships compiled JavaScript without declarations.
import { Jvt, qvt } from '../../vendor/codex-app/26.1013.40934/webview/assets/app-initial-a68277f60b93.js';
// @ts-expect-error The upstream snapshot ships compiled JavaScript without declarations.
import { d0 as chevron, f0 as initializeChevron } from '../../vendor/codex-app/26.1013.40934/webview/assets/app-shared-61271c39e3c5.js';

export interface NativeTreeItem {
  isDirectory(): boolean;
  isExpanded(): boolean;
  expand(): void;
  select(): void;
  deselect(): void;
}
export interface NativeTreeModel {
  render(options: { containerWrapper: HTMLElement }): void;
  cleanUp(): void;
  subscribe(listener: () => void): () => void;
  getItem(path: string): NativeTreeItem | undefined;
  getSelectedPaths(): string[];
  resetPaths(paths: readonly string[], options: { initialExpandedPaths: readonly string[] }): void;
  scrollToPath(path: string, options: { offset: 'nearest' }): void;
}
interface TreeOptions {
  paths: readonly string[];
  initialExpandedPaths: readonly string[];
  initialSelectedPaths?: string[];
  onSelectionChange(paths: string[]): void;
  itemHeight: number;
  stickyFolders: boolean;
  search: boolean;
  unsafeCSS: string;
  icons: typeof icons;
}

Jvt();
initializeChevron();
// BaseFileTree remaps Pierre's default chevron to this pinned 12px App asset.
export const icons = {
  set: 'complete',
  spriteSheet: `<svg data-icon-sprite aria-hidden="true" width="0" height="0" xmlns="http://www.w3.org/2000/svg"><symbol id="${chevron.name}" viewBox="${chevron.canvas.viewBox}">${chevron.body}</symbol></svg>`,
  remap: { 'file-tree-icon-chevron': { name: chevron.name as string, width: 12, height: 12 } },
};
export const FileTree = qvt as new (options: TreeOptions) => NativeTreeModel;
