import { useSyncExternalStore } from 'react';
import { requestWorkspaceFetch } from '../native/browser-workspace-rpc.ts';
import { sendHostMessage } from './host.ts';

let values: Record<string, unknown> = {};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function preference<T>(key: string, fallback: T): T { return values[key] == null ? fallback : values[key] as T; }
export function usePreference<T>(key: string, fallback: T): T {
  return useSyncExternalStore(subscribe, () => preference(key, fallback));
}
function changed(next: Record<string, unknown>) {
  values = next;
  applyAppearance();
  for (const listener of listeners) listener();
}
export async function writePreference(key: string, value: unknown) {
  await requestWorkspaceFetch(sendHostMessage, 'set-setting', { key, value });
  changed({ ...values, [key]: value });
}
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
export type ThemeVariant = 'light' | 'dark';
export type ThemePalette = { accent: string; background: string; foreground: string; uiFontFamily: string; codeFontFamily: string };
export const defaultTheme: Record<ThemeVariant, ThemePalette> = {
  light: { accent: '#339cff', background: '#ffffff', foreground: '#1a1c1f', uiFontFamily: '', codeFontFamily: '' },
  dark: { accent: '#339cff', background: '#181818', foreground: '#ffffff', uiFontFamily: '', codeFontFamily: '' },
};
export const themeSetting = (theme: ThemeVariant) => 'yard-theme-' + theme;
export function fontFamilyValue(value: unknown) {
  if (typeof value !== 'string') return '';
  const font = value.trim();
  return font.length <= 240 && /^(?:[\p{L}\p{M}\p{N} _-]+|"[\p{L}\p{M}\p{N} ._+-]+"|'[\p{L}\p{M}\p{N} ._+-]+')(?: *, *(?:[\p{L}\p{M}\p{N} _-]+|"[\p{L}\p{M}\p{N} ._+-]+"|'[\p{L}\p{M}\p{N} ._+-]+'))*$/u.test(font)
    && CSS.supports('font-family', font) ? font : '';
}
export function themePalette(theme: ThemeVariant, value: Partial<ThemePalette> | null | undefined): ThemePalette {
  const base = defaultTheme[theme];
  const color = (name: 'accent' | 'background' | 'foreground') => {
    const hex = value?.[name];
    return typeof hex === 'string' && /^#[\da-f]{6}$/i.test(hex) ? hex.toLowerCase() : base[name];
  };
  return { accent: color('accent'), background: color('background'), foreground: color('foreground'),
    uiFontFamily: fontFamilyValue(value?.uiFontFamily), codeFontFamily: fontFamilyValue(value?.codeFontFamily) };
}
function applyAppearance() {
  const theme = preference<string>('appearanceTheme', 'system');
  const dark = theme === 'dark' || theme !== 'light' && systemTheme.matches;
  const html = document.documentElement;
  const variant = dark ? 'dark' : 'light';
  html.dataset.theme = variant;
  const palette = themePalette(variant, preference<Partial<ThemePalette> | null>(themeSetting(variant), null));
  const base = defaultTheme[variant];
  const style = html.style;
  html.toggleAttribute('data-custom-theme-colors', palette.background !== base.background || palette.foreground !== base.foreground);
  const optional = (key: string, value: string) => value ? style.setProperty(key, value) : style.removeProperty(key);
  const motion = preference<string>('reduced-motion-preference', 'system');
  html.dataset.reducedMotion = String(motion === 'on' || motion === 'system' && systemMotion.matches);
  style.setProperty('--app-color-text-accent', palette.accent);
  optional('--yard-custom-background', palette.background !== base.background ? palette.background : '');
  optional('--yard-custom-foreground', palette.foreground !== base.foreground ? palette.foreground : '');
  optional('--yard-custom-accent', palette.accent !== base.accent ? palette.accent : '');
  optional('--font-ui-family', palette.uiFontFamily && palette.uiFontFamily + ', var(--font-sans-default)');
  optional('--font-code-family', palette.codeFontFamily && palette.codeFontFamily + ', var(--font-mono-default)');
  optional('--font-mono-family', palette.codeFontFamily && 'var(--font-code-family)');
  const size = Math.min(24, Math.max(11, Number(preference('sansFontSize', 14)) || 14));
  const codeSize = Math.min(24, Math.max(10, Number(preference('codeFontSize', 12)) || 12));
  html.style.setProperty('--font-ui-size', size + 'px');
  html.style.setProperty('--text-base', size + 'px');
  html.style.setProperty('--text-sm', size - 1 + 'px');
  html.style.setProperty('--yard-code-size', codeSize + 'px');
}
export function startWorkspacePreferences() {
  applyAppearance();
  systemTheme.addEventListener('change', applyAppearance);
  systemMotion.addEventListener('change', applyAppearance);
  const load = () => { void requestWorkspaceFetch<{ values: Record<string, unknown> }>(sendHostMessage, 'get-settings', {})
    .then(result => changed(result.values)).catch(console.error); };
  window.addEventListener('message', event => {
    if (event.source === window && event.origin === location.origin && event.data?.type === 'settings-updated') load();
  });
  load();
}
