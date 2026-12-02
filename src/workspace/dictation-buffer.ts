import { appendDictatedText } from './dictation-session.ts';

type DictationEditor = { dom: EventTarget; readonly composing: boolean; readonly isDestroyed: boolean };

/** Keeps final speech segments away from an active IME. A task after
 * compositionend lets the editor observe the committed DOM before insertion. */
export function createDictationBuffer(editor: DictationEditor, insert: (text: string) => void) {
  let pending = '', disposed = false, settling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (disposed || editor.isDestroyed || editor.composing || settling || !pending) return;
    const text = pending;
    pending = '';
    insert(text);
  }
  function compositionEnd() {
    settling = true;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; settling = false; flush(); }, 0);
  }
  editor.dom.addEventListener('compositionend', compositionEnd);
  return {
    append(text: string) {
      if (disposed || editor.isDestroyed) return;
      pending = appendDictatedText(pending, text);
      flush();
    },
    dispose() {
      disposed = true; pending = '';
      clearTimeout(timer);
      editor.dom.removeEventListener('compositionend', compositionEnd);
    },
  };
}
