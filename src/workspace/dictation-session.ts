export type DictationResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
export type DictationResultEvent = { resultIndex: number; results: ArrayLike<DictationResult> };

// Web Speech is still prefixed in some browsers and absent from lib.dom.
// Keep this boundary to the methods and events used by the input control.
export interface DictationRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: DictationResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type DictationConstructor = new () => DictationRecognition;
export type DictationEnvironment = {
  isSecureContext: boolean;
  SpeechRecognition?: DictationConstructor;
  webkitSpeechRecognition?: DictationConstructor;
};
export type DictationState = {
  phase: 'idle' | 'starting' | 'listening' | 'stopping';
  message?: string;
  interim?: string;
  error?: boolean;
};

export function dictationSupport(environment: DictationEnvironment) {
  if (!environment.isSecureContext) return { reason: 'Open Yard over HTTPS or localhost to use the microphone.' };
  const Recognition = environment.SpeechRecognition ?? environment.webkitSpeechRecognition;
  return Recognition ? { create: () => new Recognition() } : {
    reason: 'This browser does not provide speech recognition. Use your keyboard’s dictation or attach an audio file.',
  };
}

export function appendDictatedText(current: string, transcript: string) {
  const text = transcript.trim();
  if (!text) return current;
  // The recognizer's sentence boundaries need spaces in Latin text. Avoid
  // adding spaces within Chinese text or before punctuation.
  const gap = /[\p{L}\p{N}.!?:;”’"']$/u.test(current) && /^[\p{L}\p{N}]/u.test(text)
    && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(current)
    && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? ' ' : '';
  return current + gap + text;
}

function errorMessage(error: string) {
  switch (error) {
    case 'not-allowed': case 'service-not-allowed':
      return 'Microphone or speech recognition access was denied. Allow it in your browser’s site settings, then try again.';
    case 'audio-capture': return 'No microphone is available. Check the microphone connection and browser permissions.';
    case 'network': return 'The browser’s speech recognition service could not connect. Check your connection and try again.';
    case 'no-speech': return 'No speech was detected. Try again when you are ready to speak.';
    case 'language-not-supported': return 'The browser’s speech recognition service does not support this language.';
    case 'aborted': return 'Dictation was cancelled. Click the microphone to try again.';
    default: return 'The browser could not complete dictation. Try again or use your keyboard’s dictation.';
  }
}

type Session = { recognition: DictationRecognition; emitted: Set<number>; delivered: boolean };
let activeDictation: DictationSession | undefined;

/** One explicit microphone session. Changing input ownership invalidates all
 * callbacks before aborting, including native events already queued to run. */
export class DictationSession {
  private state: DictationState = { phase: 'idle' };
  private session?: Session;
  private listeners = new Set<() => void>();
  read = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  private publish(state: DictationState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private release(session: Session) {
    if (this.session !== session) return;
    this.session = undefined;
    if (activeDictation === this) activeDictation = undefined;
    const recognition = session.recognition;
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
  }
  private fail(session: Session, message: string) {
    if (this.session !== session) return;
    this.release(session);
    try { session.recognition.abort(); } catch { /* A disconnected service is already stopped. */ }
    this.publish({ phase: 'idle', message, error: true });
  }

  explain(message: string) { this.cancel(); this.publish({ phase: 'idle', message, error: true }); }

  start(create: () => DictationRecognition, onText: (text: string) => void, language?: string) {
    if (this.session) return;
    activeDictation?.cancel();
    let recognition: DictationRecognition;
    try { recognition = create(); }
    catch { this.explain('The browser could not start speech recognition. Try again or use your keyboard’s dictation.'); return; }
    const session: Session = { recognition, emitted: new Set(), delivered: false };
    this.session = session;
    activeDictation = this;
    recognition.continuous = true;
    recognition.interimResults = true;
    if (language) recognition.lang = language;
    recognition.onstart = () => {
      if (this.session !== session || this.state.phase === 'stopping') return;
      this.publish({ phase: 'listening', message: 'Listening… Click the microphone again to finish.' });
    };
    recognition.onresult = event => {
      if (this.session !== session) return;
      let final = '', interim = '';
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index];
        const text = result?.[0]?.transcript;
        if (typeof text !== 'string') continue;
        if (!result.isFinal) interim += text;
        else if (!session.emitted.has(index)) {
          session.emitted.add(index);
          final = appendDictatedText(final, text);
        }
      }
      if (final) {
        try { onText(final); session.delivered = true; }
        catch { this.fail(session, 'The dictated text could not be added. Stop dictation and try again.'); return; }
      }
      if (this.session === session) this.publish({ ...this.state, interim: interim.trim() || undefined });
    };
    recognition.onerror = event => { this.fail(session, errorMessage(event.error)); };
    recognition.onend = () => {
      if (this.session !== session) return;
      this.release(session);
      this.publish({ phase: 'idle', message: session.delivered ? 'Dictation added to draft.' : errorMessage('no-speech') });
    };
    this.publish({ phase: 'starting', message: 'Allow microphone access to start dictation.' });
    try { recognition.start(); }
    catch (error) {
      const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
      this.fail(session, errorMessage(name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed' : 'start-failed'));
    }
  }

  stop() {
    const session = this.session;
    if (!session) return;
    if (this.state.phase === 'stopping') { this.cancel(); return; }
    this.publish({ ...this.state, phase: 'stopping', message: 'Finishing dictation… Click again to cancel.' });
    try { session.recognition.stop(); }
    catch { this.fail(session, 'The browser could not finish dictation. Click the microphone to try again.'); }
  }

  cancel() {
    const session = this.session;
    if (session) {
      this.release(session);
      try { session.recognition.abort(); } catch { /* The native service may have ended first. */ }
    }
    this.publish({ phase: 'idle' });
  }

  dismiss() { if (this.session) this.cancel(); else this.publish({ phase: 'idle' }); }
}
