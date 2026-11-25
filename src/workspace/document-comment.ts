/** Reuse native file citations so the resulting editable chat draft keeps the
 * selected document page when it is opened again from the conversation. */
export function documentCommentPrompt(value: { path: string; page: number; quote: string; comment: string }) {
  const citation = `:codex-file-citation{path=${JSON.stringify(value.path)} purpose="source" artifact_kind="document" page_number="${value.page}"}`;
  const quoted = value.quote.split(/\r?\n/).map(line => '> ' + line).join('\n');
  return `Review this document comment:\n\n${citation}\n\n${quoted}\n\nComment:\n${value.comment.trim()}`;
}
