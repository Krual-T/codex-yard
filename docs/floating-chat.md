# Full-view floating chat

Full view keeps the open file visible and places the main conversation over it. The existing transcript and composer stay mounted through layout changes, including their selection, undo history, draft and attachments.

| Action | Behavior |
| --- | --- |
| Focus the compact input | Reveal the title and floating chat controls. |
| Click the title | Toggle the transcript inside the floating surface. The file stays open behind it. |
| Click outside the expanded chat, move focus outside, or press an unhandled Escape | Return to the compact composer. Menus, dialogs, IME composition and editor shortcuts keep their own handling. |
| Expand the text input | Increase the writing area independently of transcript expansion. Enter adds a line; Ctrl/Command+Enter sends. Collapsing restores the configured Enter preference. |
| Minimize | Show a 36px chat icon; restoring returns to the previous presentation. |
| Receive a blocking approval or input request | Reveal and expand the floating surface until the request is resolved. |
| Drag the title or grip | Dock at a top/bottom corner or bottom center. Escape cancels an in-progress drag. |
| Resize | Adjust width in either presentation and height with the transcript expanded. Resize handles also accept arrow keys, Home and End. |
| Use the grip menu | Open the main conversation in full view or minimize the composer. |
| Use a viewport below 640px | Fit the available width, dock at bottom center and disable dragging/resizing. |

Input expansion appears for multiple logical lines, at least five wrapped lines, or overflowing text. Dock, size and presentation are saved for each conversation. The default expanded size is 560 × 640px, with a 372 × 400px minimum clamped to the available viewport; compact height follows its contents.

The behavior reference is the separately inspected Codex App 26.1013.40934 floating-surface and composer components. Yard does not import those components. Remaining differences from that surface include completion previews above compact/minimized chat, corner resize handles, drag-to-corner minimization, split-pane menu actions and animated transitions. These are separate from expanding the text input or transcript.

Validation commands and disposable-fixture coverage are in [CONTRIBUTING.md](../CONTRIBUTING.md). Reference screenshots use the pinned App resources separately; production tests use Yard's React components and standalone CLI.
