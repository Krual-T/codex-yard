// Disposable browser fixture: no account, backend or real microphone access.
import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Schema } from 'prosemirror-model';
import { EditorState, Selection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { appendDictatedText, DictationButton } from '../src/workspace/dictation.tsx';
import { createDictationBuffer } from '../src/workspace/dictation-buffer.ts';
import { InputRequestCard } from '../src/workspace/turn-input.tsx';
import { AsyncQuestionPanel, AsyncQuestionsProvider } from '../src/workspace/async-questions.tsx';
import type { DictationRecognition, DictationResultEvent } from '../src/workspace/dictation-session.ts';
import type { TurnSummary } from '../lib/codex-protocol.ts';
import '../src/workspace/workspace.css';

class Recognition implements DictationRecognition {
  lang = ''; continuous = false; interimResults = false;
  onstart: DictationRecognition['onstart'] = null;
  onresult: DictationRecognition['onresult'] = null;
  onerror: DictationRecognition['onerror'] = null;
  onend: DictationRecognition['onend'] = null;
  starts = 0; stops = 0; aborts = 0;
  constructor() { recognitions.push(this); }
  start() { this.starts++; this.onstart?.(); }
  stop() { this.stops++; }
  abort() { this.aborts++; }
}
const recognitions: Recognition[] = [];
const result = (text: string, final: boolean): DictationResultEvent => ({ resultIndex: 0,
  results: [Object.assign([{ transcript: text }], { isFinal: final })] });
let lateResult: DictationRecognition['onresult'];
export type DictationFixture = typeof fixture;
declare global { interface Window { dictationFixture: DictationFixture } }
const fixture = {
  recognitions,
  result(text: string, final = true) { recognitions.at(-1)?.onresult?.(result(text, final)); },
  end() { recognitions.at(-1)?.onend?.(); },
  error(error: string) { recognitions.at(-1)?.onerror?.({ error }); },
  captureLate() { lateResult = recognitions.at(-1)?.onresult ?? null; },
  emitLate(text: string) { lateResult?.(result(text, true)); },
};
window.dictationFixture = fixture;
Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
Object.defineProperty(window, 'SpeechRecognition', { configurable: true,
  value: location.search.includes('unsupported') ? undefined : Recognition });
if (location.search.includes('insecure')) Object.defineProperty(window, 'isSecureContext', { value: false });
const history: TurnSummary[] = [{ id: 'turn', status: 'inProgress', items: [{ id: 'async-item', type: 'agentMessage',
  text: '', questions: [{ title: 'Async first', options: ['Use preset', 'Other preset'] }, { title: 'Async second', options: [] }] }] }];
const questions = [
  { id: 'first', question: 'First question', options: [], custom: true, secret: false },
  { id: 'second', question: 'Second question', options: [], custom: true, secret: false },
  { id: 'secret', question: 'Secret question', options: [], custom: true, secret: true },
];
const schema = new Schema({ nodes: { doc: { content: 'paragraph+' },
  paragraph: { content: 'text*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] }, text: {} } });
function BufferedEditor() {
  const mount = useRef<HTMLDivElement>(null), buffer = useRef<ReturnType<typeof createDictationBuffer> | null>(null);
  const [scope, setScope] = useState(0);
  useLayoutEffect(() => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, schema.text('中文草稿'))]);
    const editor = new EditorView(mount.current!, {
      state: EditorState.create({ doc, selection: Selection.atEnd(doc) }),
      attributes: { role: 'textbox', 'aria-label': 'Buffered draft', 'data-dictation-buffer-editor': '' },
      dispatchTransaction(transaction) { editor.updateState(editor.state.apply(transaction)); },
    });
    const current = createDictationBuffer(editor, text => {
      const end = editor.state.selection.to;
      const before = editor.state.doc.resolve(end).nodeBefore?.textContent ?? '';
      editor.dispatch(editor.state.tr.insertText(appendDictatedText(before, text).slice(before.length), end, end));
    });
    buffer.current = current;
    return () => { current.dispose(); buffer.current = null; editor.destroy(); };
  }, [scope]);
  return <section aria-label="Buffered editor">
    <div ref={mount} />
    <DictationButton scope={'buffered:' + scope} onText={text => buffer.current?.append(text)} />
    <button onClick={() => setScope(value => value + 1)}>Switch buffered scope</button>
  </section>;
}
function Fixture() {
  const [draft, setDraft] = useState('Typed draft');
  const [scope, setScope] = useState(0), [disabled, setDisabled] = useState(false), [mounted, setMounted] = useState(true);
  return <main style={{ margin: '30vh auto 20px', maxWidth: 720, padding: 16 }}>
    <section aria-label="Standalone" style={{ border: '1px solid #aaa', padding: 16, marginBottom: 24 }}>
      <textarea aria-label="Standalone draft" value={draft} onChange={event => setDraft(event.target.value)} />
      {mounted && <DictationButton scope={String(scope)} disabled={disabled}
        onText={text => setDraft(current => appendDictatedText(current, text))} />}
      <button onClick={() => setScope(value => value + 1)}>Switch scope</button>
      <button onClick={() => setDisabled(value => !value)}>Toggle disabled</button>
      <button onClick={() => setMounted(value => !value)}>Toggle mounted</button>
    </section>
    <InputRequestCard questions={questions} onAnswer={() => {}} onDismiss={() => {}} />
    <AsyncQuestionsProvider history={history}><AsyncQuestionPanel /></AsyncQuestionsProvider>
    <BufferedEditor />
  </main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
