<img src="public/brand/icon.svg" alt="Agent Yard" width="72" height="72">

# Agent Yard

[简体中文](README.zh-CN.md)

A self-hosted browser workspace for Codex. Continue local and SSH-hosted conversations, inspect files, use terminals, and browse web pages from one interface.

**Yard is an independent Codex client and capability host.** Building, starting, chatting, managing plugins and using supported Computer Use must work when Codex App is absent or closed. Yard owns the required runtime services and documents each feature's system dependencies. The Codex CLI and configured model provider remain prerequisites.

Install Node.js and Codex CLI, sign in, and start the workspace. The fixed web interface and Node tool adapter are checked into Git under `vendor/codex-app/26.1013.40934/`. A normal clone contains the runtime resources, with no desktop App installation or App package download during build or startup.

This is an experimental, independent project with a TypeScript host and React extensions. Its current interface is based on **Codex App 26.1013.40934**. The vendored interface is compiled upstream JavaScript, CSS, fonts and assets; the App's original TypeScript/TSX source is not included. See [third-party components](THIRD_PARTY.md).

## Current capabilities

- Continue conversations through the existing Codex daemon, including registered SSH hosts.
- Discover and add SSH profiles in Settings → Connections, and pin chats from the sidebar menu.
- Use project navigation, workspace tabs, conversation history, queued messages, and file and image attachments. New local and SSH side chats are saved in their parent conversation’s Summary on CLI 0.169.1 or later; closing their panel preserves their history and running work. See [side chats](docs/sidechat-threads.md).
- Open local and SSH chats at the latest content with two turn summaries. A running turn also reads its recent activity to recover completed progress messages; its Work control can load the remaining activity. Scroll up for older messages. Persisted messages can appear while runtime restoration, model discovery and MCP status are still pending.
- See retry or connection status during an active turn. After two minutes without observed progress, stop the task or copy a continuation draft with recent results and file paths for a new chat on the same host.
- The React workspace keeps up to ten ordinary idle conversation subscriptions per page and host, and releases them after three hours idle. Visible conversations, active tasks, unsent input, pending writes and unanswered requests remain subscribed. Reopening restores the conversation; the daemon decides when unused runtime resources can unload.
- View finished Hook invocations in More actions → Hook stats after the turn ends, including turns without a reply. Prompt-blocking reasons and Stop feedback remain visible in the conversation.
- Browse files and use terminals through Codex's existing host interfaces.
- Open web pages directly in the side panel using the visiting device’s browser.
- Display interactive HTML visualizations and the app's Mini interface.
- Preview Word, Excel, PowerPoint, PDF, Markdown and HTML files inside Yard.
- Schedule recurring prompts from Scheduled, with persistent task and run history. Yard runs them while Codex App and all browser pages are closed.
- View your Feishu calendar and pending tasks, search and read cloud documents, and open member cards with Feishu's official components. [Connect a Feishu account](docs/feishu.md).
- Browse Codeup merge requests across your organization, filter by status, or switch to your personal review and author lists. Open a request to read its conversation, commits, checks, and line-by-line diff. [Connect a Codeup account](docs/codeup.md).
- Receive task completion, failure and approval/input reminders through browser Web Push, including while Yard tabs are closed. Enable each browser in Settings → General → Notifications.
- Use original `node_repl`, Computer Use, file plugins and Browser/Chrome with independently installed runtimes. See [standalone plugin setup](docs/standalone-plugins.md) for installation and platform prerequisites.
- Use twelve native conversation tools through a permanent host, with the original
  argument schemas, history projection and passive wait behavior. See
  [tool behavior and migration limits](docs/native-app-tools.md).

Windows desktop control from WSL requires the independent interactive host described in the plugin setup guide; the Windows user must be signed in with the desktop unlocked.

The next product direction is a task dashboard: clarify and assign work, see which Agent is doing what, and distribute queued tasks to available workers. Worker assignment and its dashboard are planned features. Recurring prompts already run in the Yard service.

## Versions and requirements

| Component | Version | Role |
| --- | --- | --- |
| Codex | `0.169.1` | Required for persistent side chats and native parent/child relationships |
| Codex | `0.164.0` | Verified deployment without the desktop App: automatic backend startup, web interface, and a real model reply |
| Codex | `0.163.0` | Verified local and SSH conversations, files, terminals, and browser integration |
| Codex App interface | `26.1013.40934` | Fixed UI reference and resource snapshot tracked in Git |
| Node.js | `>=24.5` | Tested with `24.16.0`; server platform currently validated on Linux x64 |

Project, membership, pin and section migration is verified with Codex CLI 0.156.0 and 0.164.0. Read receipts require the 0.164.0 protocol. Older SSH backends retain their existing Yard sidebar state and migrate after an upgrade; connecting does not upgrade their CLI.

## Run from source

With Node.js installed, install and sign in to the validated CLI version if needed:

```bash
npm install -g @openai/codex@0.169.1
codex login
```

Clone this repository and start Yard:

```bash
git clone https://github.com/Krual-T/codex-yard.git
cd codex-yard
npm ci
npm start
```

`npm start` builds this project's host, reads the checked-in resources, then asks Codex CLI to start or reuse its daemon. Closing the web server leaves that shared daemon running. The resource snapshot occupies about **531 MiB** in the checkout and uses ordinary Git files, so Git LFS and a separate App resource download are unnecessary.

The interface and tool adapter change only when their Git snapshot is updated; local Codex App updates do not replace them. Codex backend compatibility is validated separately from the UI snapshot. Package installation and model requests still need their normal network access.

Settings → General → 模型供应商 reads config-defined providers and controls which appear in the composer. The model menu has two levels: provider, then model, with the existing effort control. DeepSeek Flash and V4 Pro use native Responses and expose Low/High/Max. This integration targets CLI 0.164.0; see [provider configuration, catalogs and compatibility](docs/model-providers.md).

Open [http://127.0.0.1:8765](http://127.0.0.1:8765). To customize the server, copy `.env.example` to `.env`. `AGENTS_CODEX_BIN` selects a CLI executable; `AGENTS_CODEX_SOCKET` connects directly to an existing backend and skips automatic daemon startup. `AGENTS_APP_TOOLS_ADAPTER` overrides the vendored adapter if needed. Use a short private `AGENTS_DATA_DIR` when necessary: the complete Unix socket path must fit within 107 bytes.

To make Yard, CLI and the desktop App use one persistent process, choose one `CODEX_HOME` and connect each client to its daemon. See [shared backend setup, including Windows/WSL](docs/shared-backend.md). Windows App can use its native SSH connection to the same daemon, including correct Linux host identity and attachment uploads; verify the installed App version as described there.

The sidebar opens with up to 50 current local conversations, read directly from the backend while the full workspace loads. You can select a conversation immediately; the workspace keeps that selection when it takes over. This initial view includes project membership and available pins, and does not load conversation history. SSH lists and the composer become available as the full workspace starts. `npm run test:startup:ui` records both initial-list paint and workspace takeover; add `-- --check-handoff` to verify selection during startup.

Unread state comes from app-server, shared with other clients of that backend. Automatic read acknowledgements and manual marks use its revision-guarded updates; old browser unread markers are removed. With chronological sorting, loaded conversations rank unread inactive threads first, active threads second, then other threads, newest first within each group. The initial request remains limited to 50; existing pagination continues without an extra history scan. Pinned and explicit manual orders stay in place. Projects, membership, pins, sections and compatible queued messages use the same backend. Legacy data is migrated per host; browser preferences retain cross-host navigation and unsent intent. See [State ownership and migration](docs/state-ownership.md).

In the React workspace, each project previews five chats and Recents previews twenty. Loaded working, unread, waiting-for-input/approval and currently open chats remain visible beyond that preview, in the existing order. Collapsed projects and groups show activity counts for their loaded chats. Show more continues to expand ordinary history; older pages use the existing cursor. Counts and visibility apply to loaded conversations, so this does not discover active tasks beyond the pages already fetched.

To share the twelve conversation tools with desktop clients using that daemon,
preview `npm run tools:configure` from the deployed checkout. Add `-- --apply`
after reviewing the plan. See [registration and migration](docs/native-app-tools.md#explicit-registration-for-app-and-yard).

For remote access, set `AGENTS_PUBLIC_ORIGIN` to the exact HTTPS origin and use a private tunnel or an authenticated reverse proxy. The server listens on loopback. It exposes file access and command execution with the connected account's permissions; it does not provide a multi-user login system. See [deployment boundaries](SECURITY.md).

The original interface contacts external configuration and event services. Normal Codex requests also use your configured model provider. A private network does not make model execution offline. Set standard proxy variables only if your network requires them.

SSH discovery reads explicit aliases from the server's `~/.ssh/config` and its `Include` files. Manual profiles remain in Yard's `native-state.json`; chat pins and their order live in the selected host's app-server Pinned section. The sidebar and conversation tools share that backend state. Yard initially reads registered desktop SSH profiles; edits made in Yard stay in Yard's data directory.

## Web pages in the side panel

Ordinary clicks on web links in conversations open in the right panel. Modified clicks and an explicit external-browser destination keep opening in the visiting device's browser. Links outside a conversation, including authentication flows, keep their external destination.

New tab has one central file/URL search. Enter a URL to render it inside Yard using the visiting device's browser; the address bar and navigation controls appear after a page opens. Text entry, scrolling, links and forms run in that page. Reloading Yard restores the submitted URL; the address controls track URLs entered in Yard. Cross-origin navigation within a page cannot update Yard's address bar or navigation history.

When `AGENTS_PUBLIC_ORIGIN` is this machine's Tailscale HTTPS address, loopback development links in local conversations automatically receive a temporary HTTPS forwarding entry and open in the right panel. The address field and restored tabs retain the original development URL. HTTP assets, APIs, event streams and WebSockets pass through; these local previews permit framing by the Yard parent. Closing a tab preserves its application and forwarding. An entry expires after 45 minutes without active requests or WebSockets; stopping or crashing Yard removes its own forwarding entries. Failed creation rolls back and offers retry, without replaying POSTs. This requires an installed, connected Tailscale CLI with HTTPS and Serve permission on a Linux/macOS service host. See [development preview behavior and lifecycle](docs/development-previews.md).

External sites must allow embedding with `frame-ancestors` / `X-Frame-Options`; Yard preserves their policies. Login sessions depend on the browser's third-party cookie and storage policies, and HTTPS Yard pages require HTTPS target sites except where the browser permits local origins. Web pages need no companion or desktop App. The page toolbar for Chrome pairing has been removed. Local-only deployments render loopback addresses on the visiting device directly.

Yard itself allows only same-origin embedding by default. Automatic Tailscale previews supply the parent permission at their forwarding entry. For a directly accessed preview on another deployment, set `AGENTS_EMBEDDING_ORIGINS` **on the preview instance** to the exact trusted parent origins, separated by spaces (for example `"http://127.0.0.1:8765 https://workbench.example.com:8765"`). Different ports count as different origins. Use the preview's HTTPS address when accessing Yard remotely. This permits the trusted site to embed and control the preview UI; it does not add parent origins to the API or WebSocket allowlist. A reverse proxy in front of the preview must also permit document navigation from the trusted parent.

## Pasting and dropping files

Paste copied files into the composer or drop them onto it. Yard uploads the browser-provided bytes, preserving filenames, then uses the existing attachment manager for local and SSH conversations. Each ordinary file can be up to 64 MiB. For SSH conversations, the Yard service copies the staged bytes directly to the selected host, avoiding large browser WebSocket messages. Clipboard images retain their 10 MiB limit. Upload failures appear in the composer; switching conversations during upload discards the pending attachment.

File paste requires the browser to expose file contents in its clipboard event. If it supplies only text or a path, select the file through the attachment menu.

In the React composer, pasting at least 5,000 characters creates a `Pasted text.txt`
attachment with an excerpt and character count. It uses the same local upload or
SSH transfer as selected files. Completed pasted attachments survive draft reloads;
failed uploads retain the original bytes for retry or removal. Up to 25,000
characters can be moved back into the editor, including after reopening a draft.
Pasted files are sent under `Files pasted by the user`; a paste-only submission
states that the file contains the user's request. The full text remains in the
file on the execution host. Reference documents keep their existing heading.

## Composer commands

Type `/` in the React composer to search commands, enabled skills and installed
plugins for the selected host and project. Use Up/Down and
Enter/Tab to choose, or Escape to dismiss. Model and Permissions open the existing
pickers; Plan and Chat change collaboration mode. Plan also applies to the first
message of a new chat. Compact frees context in an idle, existing conversation.
Status shows usage, MCP opens server settings, Goal opens the existing goal
editor, and Init prepares an editable AGENTS.md request.

The **+** menu uses the original Add section for files, folder uploads and the
available goal action, followed by installed plugins. Commands use the original
single-row icon, title and description layout. Both menus share the pinned
renderer's spacing, colors and selection styles. Existing attachment limits and
local/SSH transfers apply to uploads from the visiting device.
Selecting a skill inserts a mention and sends Codex's native skill input, which
survives drafts and queued messages. Skill and plugin discovery starts when the
menu opens, and each list appears as soon as it is available.

Type `$` to find skills or `@` to reference workspace files/folders, saved chats,
Apps, plugins, MCP resources and open web pages. File previews and their selected
text can be added to the chat, and Yard's file tree can drag references into the
composer. The microphone inserts editable speech text using the visiting
browser's recognition service. Audio uploads require a model that advertises
audio input. See [references, editing and prerequisites](docs/composer-input.md).

Type a Markdown marker followed by a space to start a heading, quote, list or task. Shift+Enter continues the current list. Fences, bold, italic, strikethrough and inline code have live shortcuts. Plain-text paste keeps its original content. History renders sent Markdown and uses the request or pasted excerpt for attachment-only titles.

Settings → Appearance controls system, light or dark mode. Each palette has its own accent, background, foreground, interface font and code font. Font names refer to fonts available on the visiting device.

## File previews

Files and opened file links share the pinned App's file-tree model. The resizable tree stays on the right while the selected document renders on the left. Folders expand in place, with native icons, keyboard navigation and virtual scrolling. Windows below 768px show documents at full width and expose the tree through the file toolbar. Desktop panes retain both columns when resized below 520px. The toolbar spans both columns, with a clickable file path and the pinned blue file-tree toggle; opening a file updates the tab title. Markdown and HTML start rendered; a single toolbar action switches to source, while links with line numbers initially reveal the source location.

Right-click a file link, Outputs entry or file-tree row for Open file, Save as and Copy path. Text files also offer Copy file contents; links can reveal the file in Yard's tree. A large Markdown preview reads up to 64 KiB first. Scrolling or selecting Load more reads the rest and parses it off the main thread, then displays further sections in batches. Line links show a 1,000-line source window around the target.

Choose **Edit file** in the workspace file tree or click the pencil in a file preview to edit the source in that tab. The editor supports UTF-8 text files up to 10 MiB on their local or SSH hosts. **Save** (Ctrl/Cmd+S) checks the version loaded by the editor and retains the draft if the file changed. Switching between source and preview keeps the editor open; the preview shows the saved file. **Rename…** (F2) renames a regular file within its directory without replacing an existing entry and updates the current tab if it displays that file.

Both workspaces preview `.docx`, `.xlsx`, `.pptx` and PDF using checked-in rendering engines. The React workspace isolates Word content in a frame with scripts disabled, and provides PDF page navigation, selectable text and zoom. CSV, TSV and XLSM use the workbook renderer; saved notebook cells and outputs have a read-only preview. Markdown (`.md` and `.markdown`) and HTML provide Preview / Source controls. Code and text, including TeX source, support highlighting, find and line navigation. HTML opens in a sandboxed page; scripts can run inside that page while access to Yard's document, storage and host APIs stays isolated. HTML previews support self-contained UTF-8 files up to 64 MiB and the same public resource origins as visualizations. Relative sibling assets are not served by this endpoint.

XLSX and PPTX files up to 10 MiB offer explicit editing and Save on their selected local or SSH host. Save checks the content version opened by the editor; a conflict preserves edits and offers an edited download or reload. Editing sessions expire after 30 minutes or a service restart. Workbooks and presentations can export PDF, including current unsaved edits. XLSM stays read-only with an explicit XLSX export. Word text selections, page references and comments can populate an editable chat draft; Word content editing and DOCX export are unavailable. TeX has a searchable source preview and an explicit notice that PDF compilation requires a host compiler service, which Yard does not yet provide. File tiles use type icons, and the composer renders Office/PDF thumbnails with a fallback icon when a preview fails.

Outputs and Sources collect the conversation's history independently of the visible message window. Outputs retain successful entries during temporary failures, offer retry and paginate long lists. Opening an empty side chat creates a local draft; its first send creates the saved child conversation. Full-width content and side chats include a main-chat tab, retain the original draft and restore the appropriate composer when switching.

Streamed assistant blocks retain their IDs and order when sparse history summaries arrive. Turn completion updates status and timing without replaying its item snapshot. Only `commentary` is grouped as Work; partial answers remain independent replies. On cold history, expanding Work restores earlier final replies omitted from the summary and keeps them visible when folded again. A full saved turn or an explicit conversation revert can replace transient contents.

React conversations and Markdown files share the same renderer, including tables, task lists, syntax highlighting, Mermaid and inline/block math. Tables update as headers and rows arrive during streaming, including tables without outer pipes. Mermaid draws when its code fence closes and follows appearance changes. HTML/SVG code blocks offer a sandboxed preview. Switching file or code preview modes preserves the mounted page's interaction state.

Superscripts support `<sup>2</sup>` and `^2^` in conversations and Markdown files; inline and fenced code stay literal. Markdown files keep leading YAML frontmatter in a Metadata disclosure, collapsed by default. Expand it to see lists, nested fields, Markdown formatting and links on the document's host. Invalid metadata retains its raw text, and Source mode preserves the entire original file.

Embed an interactive HTML diagram in Markdown with image syntax: `![Diagram description](./diagram.html)`. Reference-style images also work. Yard resolves the file relative to the Markdown document on its local or SSH host, then uses the conversation visualization renderer, including its styles, controls, saved widget state and expand action. Switching to Source preserves the running diagram. Embedded HTML uses the visualization limit of 5 MB; follow-up messages and external links require confirmation. This syntax is a Yard extension; other Markdown viewers may show the description or an unavailable image.

Files → 文档网络 opens a directory picker on first use. Choose the whole project or a folder, including its descendants. “记住这个项目的选择” saves the relative folder in Yard's existing settings, separately for each host and project root; reopening restores it. Uncheck it for a temporary scope that preserves the previous default. The scope button reopens the picker, where the saved choice can also be cleared. No configuration or copied documents are written into the project.

The graph follows [Obsidian's graph interactions](https://obsidian.md/help/plugins/graph): wheel zoom, node dragging, local neighborhoods and a collapsible settings panel. Markdown parsing and D3's Barnes–Hut force simulation run in Web Workers. The simulation includes collision avoidance and stops after settling. Canvas draws the entire scanned range. Filtering, panning, zooming and resizing reuse the same world coordinates. Labels use measured screen-space text and avoid other labels and nodes; original files also remain accessible through a keyboard-operable list.

Relationships include Markdown/reference links, `[[double links]]`, aliases and optional frontmatter sources. Folder links prefer an existing `index.md`, then fall back to `README.md`; ambiguous aliases remain unresolved. Body/source citations and directory navigation are classified separately, with navigation drawn more lightly. Missing, ambiguous, outside-scope, unscanned and unreadable targets have separate states. “文档洞察” shows folder/tag distribution, most-cited entry pages, links to review and recent file modifications. Every list opens an original document or filters the graph. Recent changes use the file's last-modified timestamp, which can also change on checkout, copying or synchronization; they do not indicate content freshness.

Up to three index snapshots stay in browser-session memory, keyed by host and scope; reopening a scope reuses its snapshot. Markdown writes through Yard's workspace RPC invalidate matching scopes. Refresh reads external changes from the original local or SSH files. Scans skip hidden entries, symlinks and dependency/build folders, read files up to 256 KiB each and report incomplete scans at 2,000 documents, 500 directories or eight million source characters. Graphs and insights cover documents actually read. No project directory name or frontmatter schema is required.

Markdown file previews load image references through Yard's file transport on the document's local or registered SSH host. Absolute paths, paths relative to the Markdown file, `file://` URLs, URL-encoded names and reference-style images are supported.

Click images in conversations or Markdown previews to open a zoomable viewer. Explicit file links also open temporary outputs outside the project directory on the selected host. Automatic output discovery collects files inside the conversation's project directory.

Native Codex file citations open the same local or SSH preview, retain code lines and document/slide/sheet locations, and show output cards with preview/download actions. Completed output citations inside the project also appear in Outputs. Legacy code citations and explicit source-file links open their selected lines.

The React conversation renderer handles the pinned Codex registry's 19 directive names: file citations, inline visualizations, artifact templates, suggested tasks, page previews, collapsible details and 13 hidden metadata directives. Template and task actions fill editable drafts. App/plugin mentions show selected-host details; skill, conversation, page, browser-tab and MCP-resource mentions retain their destinations. Cloud Pages use the pinned renderer's Open page fallback; Sites references retain their native mention presentation. Rendering metadata never executes Git or conversation-management actions.

Self-contained `http://localhost:<port>/*.html` links from local conversations also open through Yard, so a visiting computer or tablet reads the page on the Yard machine. These pages use the same 64 MiB ceiling and sandbox as HTML file previews. Yard does not forward browser credentials or follow redirects. Other local services use automatic Tailscale previews when configured, or manual Port forwarding. Inline conversation visualizations retain their separate 5 MB limit. The React workspace renders `visualize` references with the original HTML kit, saves interaction state across reloads, follows appearance changes and preserves the page when expanded. Follow-up prompts and external links require confirmation.

Binary document reads use HTTP, so they do not inherit the JSON WebSocket's 10 MiB read limit. The HTTP transfer ceiling is 64 MiB; each viewer can request a smaller limit (the Office importer requests 40 MiB). Text/RPC reads retain their existing 10 MiB limit. Registered SSH hosts use the same bounded reads and retain their selected host identity. Downloads preserve the original file bytes.

Legacy `.doc`, `.xls`, `.ppt` and OpenDocument formats currently download for opening in a local office application. Yard does not install an office conversion service.

## Port forwarding

Automatic Tailscale website previews use the separate lifecycle described above. The controls in this section manage explicit device-to-device TCP forwarding.

Open the top-left Agent Yard menu → 端口转发管理 (Port forwarding) and associate this browser with its receiving device once. Until association is complete, the panel shows setup. The service list then shows this client's forwarding status; select 转发到本机 (Forward to this device), Stop or the open-web icon. Device settings lets you correct the association. Devices reuse Settings → Connections; the Yard machine is also an explicit option.

Add a service by entering its source device, address/port and local port. The receiver is fixed to the associated device. Existing rules with the same source device, address and service port appear as one service. Starting it on another client creates or reuses that client's own listener, preserving other clients' forwarding. Editing and deleting under “⋯” affect the current client's instance; copying gives its local address. Each receiving device uses `127.0.0.1:<local port>`. Existing saved rules remain compatible.

Yard connects to both devices and relays traffic through SSH, with a reverse listener on the receiver's loopback address. Private keys stay on Yard. The receiver needs an SSH server that authorizes Yard and permits TCP forwarding, such as Termux sshd on Android or a compatible computer SSH server. Yard needs an OpenSSH client with ControlMaster support, verified on Linux. Neither endpoint needs Codex or Node.

TCP services including HTTP, databases and SSH are supported. Closing the page keeps forwarding active. Disconnected SSH tunnels report an error and can be restarted manually. Restarting Yard stops tunnels and preserves rules for manual startup; changing an SSH profile stops its tunnels. Yard must be able to reach both endpoints and carries all forwarded traffic.

## Standalone tools and plugins

The Plugins page uses the selected Codex host's native marketplace, plugin installation/removal and MCP authorization APIs. Existing Skills and MCP tools keep using the backend's configuration. Plugins that depend on an application-specific host also need that service to run independently of Codex App.

Cloud plugin access is **off by default**. The installed-plugin and local marketplace APIs read the selected host's effective configuration and installed files, so opening a conversation does not wait for the cloud directory. Settings → Plugins → Cloud plugin access enables cloud inventory and directory queries. Its optional HTTP proxy accepts a URL or a local port such as `7897`; the setting survives restarts and applies to local-host cloud inventory, listing and search. A proxy on an SSH host remains that host's responsibility. Yard leaves the shared conversation daemon's proxy environment unchanged and stops its temporary plugin query process after 30 seconds idle or when cloud access/proxy settings change. Native installation, removal, local details and MCP authorization retain their existing backend behavior.

Yard uses the original `node_repl` executable with independent Node and Codex CLI, and keeps its native tool names, descriptions, parameters and sandbox. The marketplace restores the separate original `documents`, `pdf`, `spreadsheets`, `presentations`, `template-creator`, `computer-use`, `browser` and `chrome` packages. File workflows use an explicitly copied original primary runtime; Linux Computer Use uses the original Sky helper on a selected X11/accessibility session.

New and cold-resumed local conversations receive session overrides based on their target directory. Yard startup does not change shared `config.toml`; loaded conversations retain their backend-owned tools and variables. Keep the existing title organizer and independently authorized connectors. Original runtime assets cover Linux x64 and Windows x64. WSL can control the signed-in Windows desktop through an independent interactive host. Yard's Agent Browser uses independent Chromium and needs no ChatGPT extension; controlling personal Chrome requires the official extension and native host. [Installation, original runtime preparation, platform limits and validation](docs/standalone-plugins.md).

## Scheduled tasks

Open Scheduled → Create options → Set up manually, choose a project and schedule, and save the prompt. Each run creates a new conversation; the existing task details show its history and open that conversation. Pause, resume, edit and Run now use the same page. Keep the Yard Node service running, for example under your existing service manager. Closing browser pages or Codex App does not stop scheduling; stopping Yard or the machine does.

Yard stores tasks and runs in its own data directory. It does not load the desktop App's task database or require its scheduler. After downtime, each overdue task runs once and advances to its next future time. An unfinished run blocks another run of the same task. An uncertain write is never resent automatically: inspect the conversation or recent chats, then use the recovery action below that run to release the block.

Tasks use an existing local or SSH project directory, or a new projectless directory. They inherit the CLI backend's configured permissions; approval requests wait for you to open the conversation. Browser notifications can alert you to completion, failure or requests for input. Automatic worktree creation, heartbeat runs, environment setup scripts and automatic archiving are not provided. See [scheduling design and recovery](docs/scheduled-tasks.md).

## Browser notifications

Open Settings → General → Notifications, select 开启本设备通知 and allow notifications. Set which task states to receive and use 测试通知 to check this browser. Enable the computer and tablet browsers separately. Clicking a notification opens its conversation. Existing device subscriptions continue to work after upgrading.

Web Push uses the browser's push service and a Service Worker, so the Yard page can be closed. Yard and Codex must remain running. HTTPS (or local loopback), notification permission and access to the browser's push service are required; delivery also depends on OS background settings. Fully exiting a desktop browser can pause delivery. Private VAPID keys, subscriptions and observations stay in the existing private data directory. [Setup, delivery and verification](docs/browser-notifications.md).

## Development

Homepage startup seeds the renderer's existing sidebar query cache with current project, pin and membership settings. Conversation lists continue to use live backend reads. Immutable renderer assets are adapted and compressed once in a bounded 64 MiB service cache, with startup modules prepared before accepting pages. The anonymous configuration capture uses private HTTP revalidation across reloads.

`npm run test:startup:ui` measures three cold/reload pairs against 180 synthetic conversations, five projects and three simulated SSH hosts. It checks opening a conversation, background pagination/connections, an empty sidebar and a collapsed mobile sidebar. Run it under the shared heavy-browser lock. `AGENTS_STARTUP_SOURCE` selects another built checkout for a baseline; `AGENTS_STARTUP_CONFIGURATION` optionally supplies an anonymous configuration capture directory. Evidence stays in ignored `.local/sidebar-startup/`; timings depend on the browser and hardware.

Local and SSH conversations initially read the latest two turn summaries with `thread/turns/list`. These contain the user message, final answer and timing. Running turns also read one recent item page, plus the opening items when needed, to recover completed commentary omitted by summaries. Work can expand a running turn and load its remaining pages; subsequent toggles reuse its cache. Opening a chat starts at the latest content, while scrolling up retains the native viewport behavior. Older message pages remain summaries until expanded. Explicit full-transcript consumers and the navigation rail retain their existing reads.

`npm run test:history:ui` opens the pinned interface against a disposable protocol fixture. It holds model, MCP and runtime restoration requests pending, checks that messages appear independently, then verifies lazy activity expansion, failure/retry, cached toggles, same-page switching and older-message scrolling. Pass `-- --baseline` to compare the previous three-full-turn reader and its original disclosure. `npm run test:history:cli` repeats opening, native activity expansion, switching and a streamed follow-up with an isolated real CLI and a loopback scripted provider. Neither script uses personal conversations or an external model account. Both need Chromium; the second also needs Codex CLI. Run browser checks under the shared heavy-test lock when applicable. Evidence stays in ignored `.local/conversation-history/`.

The conversation message rail appears for four or more user messages when the transcript has at least 48 CSS pixels of left gutter. It follows pane resizing and zoom, previews messages on hover, and supports clicking, dragging across loaded messages, and Alt+Up/Down. Distant navigation restores a small history window; Back to latest messages returns to the live conversation. `npm run test:message-navigation:ui` checks a 132-turn fixture against the pinned visibility function (use `-- --reference` for the pinned viewport checks). `npm run test:message-navigation:cli` verifies navigation with an isolated real CLI and a loopback provider. Run browser checks under the shared heavy-test lock; evidence stays in ignored `.local/message-navigation/`.

`npm run test:file-paste:ui` uses two isolated real CLI backends, a loopback model provider and a temporary OpenSSH server to check file paste/drop, exact upload bytes, equal filenames, 64 MiB local and SSH attachments, upload errors and conversation switching. This check requires OpenSSH client/server tools. Files use DOM clipboard fixtures; text and images use trusted Ctrl+V. Physical operating-system file clipboards require device validation. Evidence stays in ignored `.local/file-paste/`.

```bash
npm ci
npm run typecheck
npm test
```

`npm test` builds this project's host bundles and uses disposable backends. It checks that the vendored interface is served and runs the official MCP adapter integration tests using the checked-in adapter. To run just the adapter tests:

```bash
npm run test:app-tools
```

Full UI validation scripts in `scripts/verify-*.ts` use a configured CLI backend and may create real test conversations or execute commands. Inspect a script's configuration before running it against your own account. GitHub CI runs the portable tests, not these live checks.

`npm run test:read-state:cli` uses a disposable CLI `0.164.0`, a scripted loopback model provider and two independent Chromium contexts. It checks priority order, automatic and manual read marks, synchronization, reloads and legacy marker removal. It needs no personal account or external model requests. Evidence stays in ignored `.local/thread-read-state/`; `AGENTS_READ_STATE_EVIDENCE` selects its output directory.

`npm run test:turn-progress:ui` uses the fixed renderer and a disposable backend to check silent waits, native retry events, resumed output, continuation drafts, native interruption, same-page navigation and phone layout. It requires Chromium; evidence stays in ignored `.local/turn-progress/`. Run it under the shared heavy-browser lock. The timer uses progress observed while viewing the turn; running tools and pending approvals keep their native status. Copying reads at most five recent turn summaries and keeps the current request and latest completed answer, omitting image data. Review the draft, stop the original task, then send it in a new chat on the same execution host. Codex owns network retries; Yard does not replay tasks or alter provider timeouts.

`npm run test:automations:ui` checks the original Scheduled page using a disposable protocol fixture, including recovery after a lost write reply. `npm run test:automations:cli` starts an isolated CLI backend and a loopback scripted model provider, checks scheduling with no browser, restart recovery and delayed approvals, then runs the same UI against that backend. It uses no personal account or external model requests. `AGENTS_TEST_CODEX_BIN` and `AGENTS_TEST_CHROMIUM` select the installed executables. Evidence stays under ignored `.local/automations-*`.

`npm run test:port-forwarding:ui` uses a disposable OpenSSH server and keys, an isolated CLI and browser to verify actual SSH forwarding, remote port conflicts, menu controls, tablet layout, page-independent tunnels and persisted rules after restart. It requires `ssh`, `ssh-keygen`, `sshd`, the CLI and Chromium. No personal account or external model requests are used. `AGENTS_TEST_SSHD` selects sshd; `AGENTS_TEST_BROWSER_WS` connects a separate test browser. Evidence stays under ignored `.local/port-forwarding/`; temporary keys are removed with the fixture.

`npm run test:previews:ui` starts an isolated real CLI and a loopback scripted provider, then opens Word (including a file above 10 MiB), Excel, PowerPoint, PDF, HTML, Markdown and CSV from actual conversation links. It checks rendered content, embedded images, loaded slide counts, HTML interaction and isolation, source switching, and download byte preservation. It uses no personal account or external model requests. The executable and browser connection variables above also apply; provide a compatible anonymous bootstrap through `AGENTS_TEST_CONFIGURATION_SNAPSHOT` for this offline UI fixture. `AGENTS_PREVIEW_DOCX` and `AGENTS_PREVIEW_DOCX_TEXT` optionally select a private large Word file and expected text. Evidence stays under ignored `.local/file-previews/`; temporary inputs and the CLI data directory are removed afterward.

After `npm run build:host`, run `node scripts/verify-file-appearance.ts` for browser checks of composer shortcuts, attachment titles, file actions (including text editing and rename), large Markdown reads and appearance settings. Add `--reference` to check the pinned renderer or `--serve` to explore the same synthetic conversation at `127.0.0.1:18765` without connecting to your Codex daemon.

Use `AGENTS_PREVIEW_SSH=1 npm run test:previews:ui -- 说明.md` to verify Markdown image host routing with a loopback SSH transport fixture. Local and remote images have different dimensions, so the check detects reads from the wrong host.

`npm run test:notifications:ui` checks the existing Settings controls, saved preferences after reloading, tablet layout and actual Service Worker notification display with an isolated CLI and scripted provider, including after every Yard page closes. It uses disposable subscription data and a local encrypted receiver with CDP push injection; public push-service delivery and physical device policies require device validation. Evidence stays under ignored `.local/browser-notifications/`.

`npm run test:host-preferences:ui` checks SSH addition, sidebar pins, archive persistence and restoration in a disposable browser and data directory. It uses a synthetic backend by default; `AGENTS_TEST_CODEX_SOCKET`, `AGENTS_TEST_CODEX_HOME` and `AGENTS_TEST_THREAD_ID` can select a disposable CLI fixture. The fixture chat must be named `SSH and pin fixture` and contain a completed turn. With a running second turn, set `AGENTS_LIFECYCLE_ACTIVE=1` to also confirm Stop and archive and check that the turn was interrupted. SSH transport stays on a loopback test stream. `AGENTS_TEST_CHROMIUM` selects Chromium; `AGENTS_TEST_CONFIGURATION_SNAPSHOT` can supply a compatible anonymous configuration snapshot.

`npm run test:new-chat:ui` checks that a project's first message opens its conversation and appears while backend creation is still pending. Set `AGENTS_NEW_CHAT_ENTRY=global` to exercise the sidebar's top New chat button, or also set `AGENTS_NEW_CHAT_KEY=Control+Enter` to verify the renderer's background-send shortcut stays on the new-chat page. It uses a synthetic backend by default and supports the same disposable CLI variables; the selected CLI fixture must have a completed assistant message containing exactly `Previous conversation response`.

`flock /tmp/agents-workbench-heavy.lock npm run test:new-chat:ui -- --source` holds the creation reply in the React workspace until the browser switches away. It checks one first turn, the sidebar and reload, preserved drafts, rejection recovery, and normal foreground sending. For the disposable CLI backend, name the previous conversation `Previous chat`; rejection injection is only available in the synthetic backend. Evidence stays under `.local/new-chat-navigation/`.

`npm run test:mobile-input:ui` checks touch entry without composer autofocus, readable input at different app zoom settings, startup draft handoff, narrow headers with long titles, keyboard resize and scroll, sending, message bubble spacing and wrapping, and desktop focus. It uses nine touch viewport sizes with synthetic `VisualViewport` events in Chromium, including iPhone 15 (393×852) and iPhone 17 (402×874) in both orientations at device pixel ratio 3. It supports the same disposable CLI variables; the selected fixture's name must start with `Mobile chat`, with a completed reply `Mobile fixture response` and a user message starting with `长消息换行`. Physical Android Chrome and iPhone Safari focus zoom and keyboards still need device validation.

`npm run test:embedded-browser:ui` uses disposable websites and a synthetic backend to check direct rendering, touch input, forms, scrolling, address navigation, tablet layouts, reload recovery and a site's refusal to embed. Set `AGENTS_EMBEDDED_TEST_SOCKET`, `AGENTS_EMBEDDED_TEST_CODEX_HOME` and `AGENTS_EMBEDDED_TEST_THREAD` to validate against a disposable CLI conversation with a completed reply exactly `内嵌网页验收内容`. The Chromium and anonymous configuration snapshot variables above also apply. Evidence stays under ignored `.local/embedded-browser/`. Physical iPad Safari cookies and keyboard behavior require device validation.

Add `AGENTS_EMBEDDED_TAILSCALE=1` to exercise actual temporary HTTPS Serve entries, source-address restoration after a Yard restart, root-based CSS/scripts/API/WebSocket and a second Yard instance without embedding configuration. This requires this node's connected Tailscale CLI, HTTPS and Serve permission; existing Serve configuration is compared before and after cleanup. `AGENTS_EMBEDDED_CREATE_THREAD=1` can create the disposable CLI conversation through the selected test socket; its scripted provider must return the fixture links from the supplied loopback address. `AGENTS_EMBEDDED_EVIDENCE` selects a separate evidence directory.

| Directory | Purpose |
| --- | --- |
| `src/native/` | Browser bridge, HTTP/WebSocket host, files, terminals, preferences, visualizations |
| `src/browser-reuse/` | Chrome pairing, panel integration, element references |
| `lib/` | Codex transport, host tools, permissions, protocol types |
| `scripts/` | Build and optional live validation |
| `test/` | Portable tests, including the vendored official adapter |
| `vendor/codex-app/` | Fixed upstream compiled interface, assets, notices, and Node tool adapter |

Runtime state, host build output, and generated Chrome companion packages live in ignored `.local/`. Conversations remain in Codex; browser drafts remain in the browser's storage. No account data or configuration snapshot is supplied with this repository.

## Known limits

- See [host interface coverage](docs/host-interface-coverage.md) for connected conversation/search/settings controls and the remaining native host gaps.
- Compatibility depends on private desktop interfaces and the pinned renderer version.
- Full desktop parity, Git/worktree operations, and general automation are incomplete.
- Existing sessions owned by a separate stdio backend may require coordination before another client can continue them.
- Physical iPhone behavior and Windows Chrome pairing still need dedicated validation.
- The sub-two-second startup target has not been reached.

## License

Project-authored source is supplied under the [MIT license](LICENSE). Files under `vendor/codex-app/` and `vendor/native-app-tools/` are third-party compiled resources and are excluded from that MIT grant; their existing copyrights, notices and terms remain applicable. See [third-party components](THIRD_PARTY.md). This project is not affiliated with or endorsed by OpenAI.
