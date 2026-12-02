export type ComposerTrigger = { source: 'slash' | 'dollar' | 'mention'; query: string; from: number };

/** Offsets are relative to the current text block, before the caret. */
export function composerTrigger(text: string): ComposerTrigger | undefined {
  const match = /(?:^|[\s([{（【“])([/$@])([^\s\0]*)$/.exec(text);
  if (!match) return;
  const marker = match[1]!, query = match[2]!;
  if (marker === '/' && query.includes('/') || marker === '$' && /[$@/]/.test(query)) return;
  return { source: marker === '/' ? 'slash' : marker === '$' ? 'dollar' : 'mention', query,
    from: text.length - query.length - 1 };
}
