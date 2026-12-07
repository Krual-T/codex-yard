import { record } from '../native/protocol.ts';
import { compareStartupThreads, type StartupThread } from '../native/startup-sidebar.ts';

export type SidebarOrganization = 'project' | 'connection' | 'list';
export type SidebarSort = 'updated_at' | 'created_at' | 'manual';
export const projectExpandedKey = (id: string) => 'sidebar-project-expanded-v1-codex:' + id;
export const chatOrderKey = 'unified-sidebar-chat-order-v1';
export const chatItemKey = (id: string, hostId = 'local') => hostId === 'local'
  ? 'codex:thread:local:' + id : 'yard:thread:' + encodeURIComponent(hostId) + ':' + id;

export function sidebarPreferences(atoms: Record<string, unknown>) {
  const organize = atoms['sidebar-organize-mode-v1'];
  const sort = atoms['thread-sort-key'] ?? atoms['unified-sidebar-sort-mode-v1'];
  return {
    organize: organize === 'connection' || organize === 'list' ? organize : 'project' as SidebarOrganization,
    sort: sort === 'created_at' || sort === 'manual' ? sort : 'updated_at' as SidebarSort,
    keepProjectsInRecents: atoms['sidebar-keep-projects-in-recent-v1'] !== false,
    projectsExpanded: atoms['sidebar-project-list-expanded-v1'] !== false,
    collapsed: record(atoms['sidebar-collapsed-sections-v1']),
    chatOrder: Array.isArray(atoms[chatOrderKey]) ? (atoms[chatOrderKey] as unknown[]).filter((id): id is string => typeof id === 'string') : [],
  };
}

export function sortSidebarThreads<T extends StartupThread & { hostId?: string }>(threads: readonly T[], sort: SidebarSort, order: readonly string[] = []): T[] {
  if (sort === 'manual') {
    const positions = new Map(order.map((id, index) => [id, index]));
    const position = (thread: T) => positions.get(chatItemKey(thread.id, thread.hostId)) ??
      positions.get(thread.id) ?? positions.get(chatItemKey(thread.id)) ?? Infinity;
    return [...threads].sort((a, b) => position(a) - position(b) || compareStartupThreads(a, b));
  }
  return [...threads].sort(sort === 'created_at' ? (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || compareStartupThreads(a, b)
    : compareStartupThreads);
}

/** Replace the visible order while retaining unloaded identities in their slots. */
export function reorderSidebarItems(stored: readonly string[], visible: readonly string[], moved: string, before?: string) {
  const ordered = [...new Set(visible)].filter(id => id !== moved);
  const index = before ? ordered.indexOf(before) : -1;
  ordered.splice(index < 0 ? ordered.length : index, 0, moved);
  const visibleIds = new Set(visible);
  let next = 0;
  return [...new Set([...stored.map(id => visibleIds.has(id) ? ordered[next++] : id).filter((id): id is string => !!id), ...ordered.slice(next)])];
}
