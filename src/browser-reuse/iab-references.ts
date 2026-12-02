import type { ComposerReference } from '../workspace/composer-references.ts';
import type { IabPanelState } from './iab-protocol.ts';

/** browserId names the session in Browser discovery metadata, not its `iab` selector. */
export function iabTabReference(sessionId: string, tab: IabPanelState['tabs'][number]): ComposerReference | undefined {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) || !Number.isSafeInteger(tab.id) || tab.id <= 0) return;
  let url: URL;
  try { url = new URL(tab.url); } catch { return; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
  const label = tab.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim() || url.hostname;
  const query = new URLSearchParams({ mention: 'tab-v1', browserId: sessionId, tabId: String(tab.id), title: tab.title, url: tab.url });
  return { kind: 'web', label, path: 'plugin://browser?' + query };
}
