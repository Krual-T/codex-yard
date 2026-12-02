# Composer references

Type `$` for enabled skills, `@` for references, or `/` for commands. Up/Down selects a result, Enter/Tab inserts it, and Escape keeps the unfinished text. Markers work at the start of a paragraph or after whitespace/opening punctuation. Email addresses, URLs, escaped markers and ordinary paths remain text.

The `@` picker uses the conversation's selected host:

| Reference | Discovery and input |
| --- | --- |
| Files and folders | Lists the workspace root initially; typing uses Codex fuzzy file search. Selected paths remain on that host. Files dragged from Yard's tree insert references; files from the device upload their bytes. |
| Chats | Recent saved chats; typing searches their titles. The current chat is excluded. Links retain remote host identity. |
| Apps | Paginated `app/list`, excluding disabled/inaccessible entries. Selection adds the native app `mention` input. The CLI account must already have access. |
| Plugins | Installed, enabled plugins from the existing plugin catalog. |
| MCP resources | Paginated server resource catalogs. Links retain the server and resource URI; reading content uses the existing MCP resource tools. |
| Web pages | Open ordinary web tabs in this conversation. The Agent Browser panel also offers its actual controlled tabs while visible, including session ID, tab ID, title and URL for the Browser skill's existing tab-mention handling. |

File links, previews and tree rows offer **Add to chat**. Selecting text in a text/code preview exposes **Add selection to chat**, which appends a path with its line range and a quoted copy of the selection. Ordinary web pages and the Agent Browser panel have corresponding add buttons. Actions belong to the conversation that opened them; delayed menus or discovery replies cannot insert into a different chat.

Explicit references use `[@label](destination)` in the saved prompt and render as editor chips. Skills keep their existing `[$name](skill-path)` representation and native skill input. Drafts, send, steer, queue recovery and message editing retain these representations; text annotation ranges use UTF-8 byte offsets. Unknown original annotations appear as protected chips during message editing. Their surrounding text can change, and their original metadata is preserved. Queue entries containing data the editor cannot reconstruct keep their edit action disabled.

The microphone uses [browser dictation](dictation.md) and inserts editable text. It starts only after a click, waits for an active Chinese input method to commit, and cancels when the input changes owner or the page hides. Audio uploads use the native `localAudio` input. Before sending, Yard checks the selected model's `inputModalities`; models that do not advertise `audio` retain the draft with an explanation. Browser dictation can produce text for those models.

## Verification and prerequisites

After building, run these checks under the shared heavy-test lock:

```sh
flock /tmp/agents-workbench-heavy.lock node scripts/verify-composer-references.ts
flock /tmp/agents-workbench-heavy.lock node scripts/verify-composer-commands.ts
flock /tmp/agents-workbench-heavy.lock node scripts/verify-direct-file-edit.ts
flock /tmp/agents-workbench-heavy.lock node scripts/verify-dictation.ts
flock /tmp/agents-workbench-heavy.lock node scripts/verify-iab-references.ts
node scripts/verify-composer-input-cli.ts
```

Reference validation uses an isolated Codex CLI and loopback Responses provider. It tests actual workspace files, chats, skills, sends and saved annotations, with synthetic App/MCP catalogs for discovery. It blocks original App JavaScript asset requests. The dictation fixture bundles the React components directly and uses a fake recognition service, including a real ProseMirror input-method interaction. The IAB fixture uses the actual React panel with an in-memory backend to check tab references, navigation, closing, scope changes and retaining backend tabs after unmount. No check starts a real microphone or uses a personal account. Evidence stays in ignored `.local/` directories.

The native input CLI check uses two synthetic model catalogs and compares the received WAV bytes against the source. CLI 0.172.0 accepted and persisted native App mentions. An authenticated connector's tool activation still requires its account and runtime. A fixture model catalog advertising audio caused the CLI to transmit the exact WAV bytes as `input_audio`; the catalog without audio support omitted audio, which is why Yard rejects that case before sending. These fixture results do not establish audio support for a published model.

Browser references need the existing Browser plugin/runtime and executable configuration. Dictation needs a supported visiting browser, HTTPS or localhost, permission, and the browser's recognition service. Physical mobile browsers and live speech-service availability require device testing. This change adds no App snapshot dependency. Existing workspace styling/fonts and the file tree still use transitional snapshot resources; the repository's full snapshot-free release gate remains open.

The direct-edit fixture also ran against App UI 26.1013.40934 at 1440 × 1000 in light mode. Existing differences remain: Yard keeps the split chat/file/tree layout while the reference opens a wider file view; rendered body line height is 22.4px versus 19.6px, with different content padding and toolbar controls. These captures do not pass the 1:1 appearance gate.
