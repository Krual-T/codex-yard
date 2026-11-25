export type TextMatch = { line: number; column: number; length: number };
export function findTextMatches(lines: readonly string[], query: string): TextMatch[] {
  if (!query) return [];
  const needle = query.toLocaleLowerCase();
  const matches: TextMatch[] = [];
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index]!.toLocaleLowerCase();
    let offset = 0, at: number;
    while ((at = text.indexOf(needle, offset)) >= 0) {
      matches.push({ line: index + 1, column: at, length: query.length });
      offset = at + Math.max(1, needle.length);
    }
  }
  return matches;
}

export function sourceLine(value: string | number, lineCount: number) {
  const line = Number(value);
  return Number.isFinite(line) && line >= 1 ? Math.max(1, Math.min(lineCount, Math.floor(line))) : undefined;
}
