# Browser dictation

The microphone in the composer and free-form question replies uses the visiting device’s `SpeechRecognition` or `webkitSpeechRecognition` API. Yard checks for both names. Availability varies by browser and device; a missing API opens an explanation with keyboard dictation and audio attachment alternatives.

Open Yard over **HTTPS or localhost**, then click the microphone and grant the browser’s microphone/speech permission. Merely opening a conversation does not start recording. The browser language selects the recognition language. Secret/password question fields do not offer dictation.

Final results append to the latest draft; interim words appear in the microphone’s status popup. If the composer has an active input method (for example, Chinese pinyin), final speech waits until its text commits. Dictation never sends the draft. Click the microphone again to finish and accept the last result. Click again while it is finishing, or close the status popup, to cancel further results. Changing the conversation/question, hiding the page, or disabling/removing the input cancels recording and ignores late browser events. Text already added remains in the draft.

The browser may send audio to its own recognition service and may require a network connection. Yard does not add an account or transcription endpoint and does not enable the experimental on-device API. Permission denial, no microphone, silence, connection failure and unsupported languages show a retry explanation. The browser’s site settings control microphone permission.

References: [Web Speech API specification](https://webaudio.github.io/web-speech-api/), [browser support and service behavior](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition), [recognition errors](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionErrorEvent/error).
