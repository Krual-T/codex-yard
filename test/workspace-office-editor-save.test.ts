import assert from 'node:assert/strict';
import test from 'node:test';
import { saveWorkspaceFile, WorkspaceFileSaveError, workspaceBytesBase64 } from '../src/workspace/save-workspace-file.ts';
import { documentCommentPrompt } from '../src/workspace/document-comment.ts';
import { lexMessage, linkedWorkspaceOutputs } from '../src/workspace/output-files.ts';
import { citationFile, type MessageDirective } from '../src/workspace/message-directives.ts';
import { walkTokens } from 'marked';

test('An explicit editor save binds the exported bytes to the original host, path and revision', async t => {
  const value = { hostId: 'remote-ssh:fixture', path: '/project/sheet.xlsx', base64: 'ZXhwb3J0ZWQ=', expectedRevision: 'original-revision' };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/files/save'); assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(String(options.body)), value);
    return Response.json({ revision: 'saved-revision' });
  });
  assert.deepEqual(await saveWorkspaceFile(value), { revision: 'saved-revision' });
});

test('An editor conflict is surfaced without a second write or an implicit overwrite', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'The file changed on its host. Reload or download your edited copy.' }, { status: 409 }));
  await assert.rejects(saveWorkspaceFile({ hostId: 'local', path: '/project/slides.pptx', base64: 'AA==', expectedRevision: 'old' }),
    (error: unknown) => error instanceof WorkspaceFileSaveError && error.conflict && /file changed/.test(error.message));
  assert.equal(calls.mock.callCount(), 1);
});

test('Editor save requires a confirmed replacement revision and base64 handles buffers beyond argument limits', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true }));
  await assert.rejects(saveWorkspaceFile({ hostId: 'local', path: '/project/slides.pptx', base64: 'AA==', expectedRevision: 'old' }), /did not confirm/);
  const bytes = Uint8Array.from({ length: 300_000 }, (_, index) => index % 256);
  assert.equal(workspaceBytesBase64(bytes), Buffer.from(bytes).toString('base64'));
});

test('A Word comment draft preserves the selected page, original text and literal document path', () => {
  const path = '/project/方案 "A" #1.docx';
  const prompt = documentCommentPrompt({ path, page: 3, quote: '原文第一行\n原文第二行', comment: '  请核查依据。  ' });
  const citations: MessageDirective[] = [];
  walkTokens(lexMessage(prompt), token => { if (token.type === 'message-directive') citations.push(token as MessageDirective); });
  assert.equal(citations.length, 1);
  assert.deepEqual(citationFile(citations[0]!.attributes, '/project'), {
    path, name: '方案 "A" #1.docx', preview: 'office', artifact: { target: { artifactKind: 'document', pageNumber: 3 } },
  });
  assert.ok(prompt.includes('> 原文第一行\n> 原文第二行'));
  assert.ok(prompt.endsWith('Comment:\n请核查依据。'));
  assert.deepEqual(linkedWorkspaceOutputs([{ id: 'comment', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: prompt }] }], '/project'), []);
});
