import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendDictatedText, DictationSession, dictationSupport, type DictationRecognition,
  type DictationResult, type DictationResultEvent } from '../src/workspace/dictation-session.ts';

class Recognition implements DictationRecognition {
  lang = '';
  continuous = false;
  interimResults = false;
  onstart: DictationRecognition['onstart'] = null;
  onresult: DictationRecognition['onresult'] = null;
  onerror: DictationRecognition['onerror'] = null;
  onend: DictationRecognition['onend'] = null;
  starts = 0;
  stops = 0;
  aborts = 0;
  startError?: Error;
  stopError?: Error;
  abortError?: Error;
  start() { this.starts++; if (this.startError) throw this.startError; }
  stop() { this.stops++; if (this.stopError) throw this.stopError; }
  abort() { this.aborts++; if (this.abortError) throw this.abortError; }
}
const result = (transcript: string, isFinal = true): DictationResult => Object.assign([{ transcript }], { isFinal });
const event = (...results: DictationResult[]): DictationResultEvent => ({ resultIndex: 0, results });

test('support checks the secure context and both browser constructors without opening the microphone', () => {
  let created = 0;
  class Native extends Recognition { constructor() { super(); created++; } }
  const support = dictationSupport({ isSecureContext: true, SpeechRecognition: Native });
  assert.equal(created, 0);
  assert.ok(support.create?.() instanceof Native);
  assert.equal(created, 1);
  assert.ok(dictationSupport({ isSecureContext: true, webkitSpeechRecognition: Native }).create?.() instanceof Native);
  assert.match(dictationSupport({ isSecureContext: false, SpeechRecognition: Native }).reason!, /HTTPS or localhost/);
  assert.match(dictationSupport({ isSecureContext: true }).reason!, /browser does not provide speech recognition/);
  assert.equal(created, 2);
});

test('final results append once while interim text stays a preview and natural completion does not restart', () => {
  const session = new DictationSession(), recognition = new Recognition(), received: string[] = [];
  let updates = 0;
  const unsubscribe = session.subscribe(() => updates++);
  assert.deepEqual(session.read(), { phase: 'idle' });
  assert.equal(recognition.starts, 0);
  session.start(() => recognition, text => received.push(text), 'zh-CN');
  assert.equal(recognition.starts, 1);
  assert.equal(recognition.lang, 'zh-CN');
  assert.equal(recognition.continuous, true);
  assert.equal(recognition.interimResults, true);
  assert.equal(session.read().phase, 'starting');
  recognition.onstart?.();
  assert.equal(session.read().phase, 'listening');
  recognition.onresult?.(event(result('thinking', false)));
  assert.equal(received.length, 0);
  assert.equal(session.read().interim, 'thinking');
  recognition.onresult?.(event(result('First sentence.'), result('Second sentence.'), result('part', false)));
  assert.deepEqual(received, ['First sentence. Second sentence.']);
  assert.equal(session.read().interim, 'part');
  recognition.onresult?.({ resultIndex: 2, results: [result('First sentence.'), result('Second sentence.'), result('Third sentence.')] });
  recognition.onresult?.(event(result('First sentence.'), result('Second sentence.'), result('Third sentence.')));
  assert.deepEqual(received, ['First sentence. Second sentence.', 'Third sentence.']);
  assert.equal(session.read().interim, undefined);
  const lateEnd = recognition.onend;
  recognition.onend?.();
  assert.equal(session.read().phase, 'idle');
  assert.match(session.read().message!, /added to draft/);
  assert.equal(recognition.onresult, null);
  assert.equal(recognition.starts, 1);
  assert.equal(recognition.aborts, 0);
  const completed = session.read();
  lateEnd?.();
  assert.equal(session.read(), completed);
  unsubscribe();
  const subscribedUpdates = updates;
  session.dismiss();
  assert.equal(updates, subscribedUpdates);
});

test('stop accepts the last final text, and a second stop cancels a stalled browser', () => {
  const session = new DictationSession(), recognition = new Recognition(), received: string[] = [];
  session.start(() => recognition, text => received.push(text));
  session.stop();
  assert.equal(session.read().phase, 'stopping');
  assert.equal(recognition.stops, 1);
  recognition.onstart?.();
  assert.equal(session.read().phase, 'stopping', 'a late start event cannot undo Stop');
  recognition.onresult?.(event(result('last words')));
  recognition.onend?.();
  assert.deepEqual(received, ['last words']);
  assert.equal(recognition.aborts, 0);
  const stalled = new Recognition();
  session.start(() => stalled, text => received.push(text));
  const lateResult = stalled.onresult;
  session.stop();
  session.stop();
  assert.equal(stalled.stops, 1);
  assert.equal(stalled.aborts, 1);
  assert.deepEqual(session.read(), { phase: 'idle' });
  lateResult?.(event(result('ignore cancelled text')));
  assert.deepEqual(received, ['last words']);
});

test('cancel invalidates queued results before abort and retry keeps its own callbacks', () => {
  const session = new DictationSession(), first = new Recognition(), received: string[] = [];
  session.start(() => first, text => received.push(text));
  const oldResult = first.onresult, oldError = first.onerror, oldEnd = first.onend;
  first.abort = () => { first.aborts++; oldResult?.(event(result('abort result'))); oldEnd?.(); };
  session.cancel();
  assert.equal(first.aborts, 1);
  assert.deepEqual(session.read(), { phase: 'idle' });
  assert.equal(received.length, 0);
  const second = new Recognition();
  session.start(() => second, text => received.push(text));
  second.onstart?.();
  oldResult?.(event(result('stale words'))); oldError?.({ error: 'network' }); oldEnd?.();
  assert.equal(session.read().phase, 'listening');
  second.onresult?.(event(result('current words')));
  assert.deepEqual(received, ['current words']);
  session.cancel();
});

test('only one input can own the microphone and an active input cannot start twice', () => {
  const first = new DictationSession(), second = new DictationSession();
  const a = new Recognition(), b = new Recognition();
  const received: string[] = [];
  first.start(() => a, text => received.push(text));
  first.start(() => { throw new Error('Must not create a second recognizer'); }, () => {});
  const lateA = a.onresult;
  second.start(() => b, text => received.push(text));
  assert.deepEqual(first.read(), { phase: 'idle' });
  assert.equal(a.aborts, 1);
  lateA?.(event(result('old input')));
  b.onresult?.(event(result('new input')));
  assert.deepEqual(received, ['new input']);
  second.cancel();
});

test('native failures release the microphone and retain an actionable message after late end', () => {
  for (const [error, message] of [
    ['not-allowed', /denied.*site settings/], ['service-not-allowed', /denied/], ['audio-capture', /No microphone/],
    ['network', /service could not connect/], ['no-speech', /No speech was detected/],
    ['language-not-supported', /does not support this language/], ['aborted', /cancelled/], ['unexpected', /Try again/],
  ] as const) {
    const session = new DictationSession(), recognition = new Recognition();
    session.start(() => recognition, () => assert.fail('No final text is expected'));
    const end = recognition.onend;
    recognition.onerror?.({ error });
    assert.equal(recognition.aborts, 1, error);
    assert.equal(session.read().phase, 'idle', error);
    assert.equal(session.read().error, true, error);
    assert.match(session.read().message!, message);
    const failure = session.read();
    end?.();
    assert.equal(session.read(), failure, 'late end must retain ' + error);
  }
});

test('synchronous constructor, start, stop, abort and text callback failures clean up safely', () => {
  const session = new DictationSession();
  session.start(() => { throw new Error('Missing recognition service'); }, () => {});
  assert.equal(session.read().phase, 'idle');
  assert.match(session.read().message!, /could not start/);
  for (const name of ['NotAllowedError', 'SecurityError', 'InvalidStateError']) {
    const recognition = new Recognition();
    recognition.startError = Object.assign(new Error('Cannot start'), { name });
    session.start(() => recognition, () => {});
    assert.equal(recognition.aborts, 1);
    assert.equal(session.read().phase, 'idle');
    assert.match(session.read().message!, name === 'InvalidStateError' ? /could not complete/ : /denied/);
  }
  const cannotStop = new Recognition();
  cannotStop.stopError = new Error('Disconnected');
  session.start(() => cannotStop, () => {}); session.stop();
  assert.equal(cannotStop.aborts, 1);
  assert.match(session.read().message!, /could not finish/);
  const callbackFailure = new Recognition();
  session.start(() => callbackFailure, () => { throw new Error('Input was removed'); });
  callbackFailure.onresult?.(event(result('words')));
  assert.equal(callbackFailure.aborts, 1);
  assert.match(session.read().message!, /could not be added/);
  const cannotAbort = new Recognition();
  cannotAbort.abortError = new Error('Already disconnected');
  session.start(() => cannotAbort, () => {});
  assert.doesNotThrow(() => session.cancel());
  assert.deepEqual(session.read(), { phase: 'idle' });
});

test('ending without a result explains silence and dismissing an active session cancels it', () => {
  const session = new DictationSession(), recognition = new Recognition();
  session.start(() => recognition, () => assert.fail('Silence cannot insert text'));
  recognition.onend?.();
  assert.match(session.read().message!, /No speech was detected/);
  session.dismiss();
  assert.deepEqual(session.read(), { phase: 'idle' });
  const active = new Recognition();
  session.start(() => active, () => {});
  session.dismiss();
  assert.equal(active.aborts, 1);
  assert.deepEqual(session.read(), { phase: 'idle' });
});

test('dictated text preserves the current typed draft, existing whitespace and multilingual boundaries', () => {
  assert.equal(appendDictatedText('typed while listening', ' spoken words '), 'typed while listening spoken words');
  assert.equal(appendDictatedText('First sentence.', 'Next sentence.'), 'First sentence. Next sentence.');
  assert.equal(appendDictatedText('Key:', 'value'), 'Key: value');
  assert.equal(appendDictatedText('hello\n', 'world'), 'hello\nworld');
  assert.equal(appendDictatedText('hello ', 'world'), 'hello world');
  assert.equal(appendDictatedText('hello', ','), 'hello,');
  assert.equal(appendDictatedText('你好', '世界'), '你好世界');
  assert.equal(appendDictatedText('世界。', '继续'), '世界。继续');
  assert.equal(appendDictatedText('メモ', '続き'), 'メモ続き');
  assert.equal(appendDictatedText('Draft', '  '), 'Draft');
  assert.equal(appendDictatedText('', 'new draft'), 'new draft');
});
