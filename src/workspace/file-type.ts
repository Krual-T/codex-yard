/** Semantic groups shared by attachments, Summary, tabs and the file browser. */
export function fileType(name: string) {
  if (/\.(docx?|odt|rtf)$/i.test(name)) return 'document';
  if (/\.(xlsx?|xlsm|csv|tsv|ods)$/i.test(name)) return 'spreadsheet';
  if (/\.(pptx?|odp)$/i.test(name)) return 'presentation';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(png|jpe?g|webp|gif|avif|svg|bmp|ico|tiff?)$/i.test(name)) return 'image';
  if (/\.ipynb$/i.test(name)) return 'notebook';
  if (/\.(md|markdown|txt|log|tex)$/i.test(name)) return 'text';
  if (/\.(zip|gz|tgz|tar|7z|rar|bz2|xz)$/i.test(name)) return 'archive';
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|[ch]|[ch]pp|cc|css|s[ac]ss|json[lc]?|ya?ml|toml|xml|sh|bash|sql|r|swift|kt|vue|svelte|diff|patch|rb|php|ini|cfg|conf|env|bat|ps1|lua|exs?|erl|hs|jl|pl|dockerfile|mk)$/i.test(name) ||
      /^(?:Dockerfile(?:\..+)?|Makefile|GNUmakefile|CMakeLists\.txt|Gemfile|Rakefile|Procfile|\.gitignore|\.gitattributes|\.dockerignore|\.editorconfig|\.env(?:\..+)?)$/i.test(name.split('/').at(-1) ?? name)) return 'code';
  return 'file';
}

export function textFileLanguage(name: string): string {
  const base = name.split('/').at(-1)?.toLowerCase() ?? '';
  const extension = base.split('.').at(-1) ?? '';
  const aliases: Record<string, string> = { ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
    py: 'python', rs: 'rust', sh: 'bash', jsonc: 'json', jsonl: 'json', yml: 'yaml', h: 'c', hpp: 'cpp', cc: 'cpp',
    md: 'markdown', kt: 'kotlin', rb: 'ruby', ps1: 'powershell', tex: 'latex', txt: 'plaintext', log: 'plaintext' };
  if (/^dockerfile(?:\.|$)/.test(base)) return 'dockerfile';
  if (/^(?:gnu)?makefile$/.test(base) || extension === 'mk') return 'makefile';
  return aliases[extension] ?? extension;
}
