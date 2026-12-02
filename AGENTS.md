# Development

## Product invariant: independent operation

Yard is an independent Codex client and capability host. The target has three release gates:

1. Build, start, run the default tests and exercise all supported features with the Codex desktop App absent and stopped. Do not access its installation, private sockets or process.
2. Repeat in the same clean checkout without `vendor/codex-app/`, prior build artifacts or another copy of the compiled App UI. No original UI JS, CSS, HTML, fonts or assets may be required by the production build or runtime. Remove the legacy renderer fallback. Use Yard's React/TypeScript UI, documented standalone libraries and public Codex CLI/App Server interfaces.
3. Compare shared UI surfaces against Codex App 26.1013.40934 with matching data, viewport, zoom, fonts and appearance. Check screenshots and computed styles in equivalent interaction states. List differences; an approximate match does not pass the 1:1 gate.

The original UI can be used in explicit comparison tests, separate from the default build and tests. During migration, keep the existing capabilities working, add no new snapshot dependencies, and list what still needs the snapshot. The Codex CLI, model provider, OS permissions and documented plugin runtimes remain prerequisites.

For each integration, verify the actual user action and capability lifecycle with the App installation unavailable. Closing the Yard page must preserve work owned by the persistent Yard service or Codex backend. Report supported platforms and remaining environment prerequisites precisely. Computer Use setup and service ownership are described in `docs/standalone-plugins.md`.

## Development workflow

Run the npm commands below from the repository root. Keep development and validation in a focused topic branch and an isolated worktree, and preserve existing changes. The published repository contains the source, tests and runtime resources needed to build Yard independently.

Read README.md and CONTRIBUTING.md before changing the project. Use a focused topic branch and an isolated worktree for ongoing changes. Preserve existing user changes.

Production modules and new scripts use strict TypeScript. New UI uses React. Prefer the existing Codex transport and host interfaces over a second implementation of the same capability.

Run `npm run typecheck` and `npm test` for code changes. For migrated UI, also exercise the actual feature with the replaced snapshot resources blocked. Use an isolated Codex CLI backend with a loopback model fixture for integration validation. Record the actual CLI/daemon version separately from the App UI reference version.

The legacy App web resources under `vendor/codex-app/` are transitional. The separate conversation tool adapter and kernel are under `vendor/native-app-tools/`; original Node REPL/Sky resources are under `vendor/node-repl/`. Preserve upstream notices for retained components and update THIRD_PARTY.md as dependencies change. Never commit `.local/`, `.env`, credentials, user conversations, or private validation artifacts. Do not restart a shared instance or modify the user's Codex/Chrome configuration as part of ordinary testing.

The canonical file/browser/computer plugins under `plugins/` preserve original names and resources. Their upstream notices remain in force; project-authored runtime loaders and lifecycle adapters must stay separate from copied code. The old `yard-*` packages are retained for existing installations and are no longer in the marketplace catalog. Update `docs/standalone-plugins.md` when changing supported platforms or prerequisites.
