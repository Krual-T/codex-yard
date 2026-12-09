# Feishu calendar, tasks, documents and member cards

Feishu is optional and available in the React workspace (`AGENTS_SOURCE_WORKSPACE=1`).
One Feishu account is connected per Yard instance. Anyone who can use that
instance can see the connected calendar, enabled tasks and documents the
account can access, so keep Yard private or behind an
authenticated HTTPS proxy. The connection does not change the Codex account,
local projects, or SSH hosts.

1. In [Feishu Developer Console](https://open.feishu.cn/app), create or select
   an app available to the accounts that will use this instance. A dedicated
   app keeps the integration independent from other automations.
2. In **Permissions & Scopes**, select these user scopes and use
   [Add in bulk](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/g).
   Publish the app configuration if required and enable refresh of user access
   tokens in the app.

   | Capability | User scopes |
   | --- | --- |
   | Calendar | `calendar:calendar:read`, `calendar:calendar.event:read` |
   | Tasks | `task:task:read` |
   | Full document search | `search:docs:read` |
   | Official search component | `component:selector` |
   | Official document preview | `drive:drive` |
   | Official member card | `component:user_profile` |
   | Stay signed in | `offline_access` |

3. Set `AGENTS_FEISHU_APP_ID` and `AGENTS_FEISHU_APP_SECRET` in the Yard service
   environment (the private `.env` at the project root when using `npm start`).
   Optionally set `AGENTS_FEISHU_ORGANIZATION` to display an organization label.
4. Restart Yard, open **Settings → Feishu** and select **Sign in with Feishu**
   (or **Update Feishu access** for an existing connection). Approve the
   requested capabilities together in one Feishu session. When Feishu
   returns a partial grant, Settings shows any missing capabilities. Declining
   an update leaves the working connection in place.
   Yard uses the same [OAuth device authorization flow as the official CLI](https://github.com/larksuite/cli/blob/main/internal/auth/device_flow.go).
   No OAuth redirect URL is needed. If the browser blocks the new tab, select
   **Open Feishu** in the waiting dialog. Yard completes sign-in on the
   server even if you close the settings page before confirming in Feishu.

The sidebar shows **Feishu** after you connect. It reads your primary calendar
with the connected user's access, expands recurring events, and groups today
and this week in the visiting browser's time zone. The calendar is read-only;
an available event link opens in Feishu. Scheduled still controls Yard tasks.

## My tasks

Open **Feishu → My tasks** for unfinished tasks assigned to you. The page
shows due dates and overdue items, loads up to 50 tasks per page, and links
back to Feishu for editing or completion.

Yard reuses the same calendar range or task page for up to 20 seconds. Use
**Refresh calendar** or **Refresh tasks** to fetch the current list immediately.
List results stay in the Yard process; they are not stored in the browser.

## Documents

In **Feishu → Documents**, **Search Feishu** opens the
[official Selector](https://open.feishu.cn/document/common-capabilities/web-components/selector)
for title and content search across visible documents and wiki entries.
**Full search** uses the [same Feishu search API as the official CLI](https://github.com/larksuite/cli/blob/main/shortcuts/drive/drive_search.go)
and shows excerpts and up to 20 results per page for a keyword of up to 30 characters.
Full search is also available when only the search API permission is granted.

Select a Docx or wiki document, or paste an address under **Open a document link**.
The [official Docs Component](https://open.feishu.cn/document/uYjL24iN/uYDO3YjL2gzN24iN3cjN/introduction)
renders the document body in read-only mode. Use **Open in Feishu** for editing
or sharing, or for document types that cannot be embedded. The connected Feishu
user still needs access to the document.

The sidebar avatar opens the [official member card](https://open.feishu.cn/document/uYjL24iN/uQDO3YjL0gzN24CN4cjN/profile-component)
via **Member card**. When the Selector provides the document owner's Feishu
`open_id`, the reader shows a button to view that owner's card.

## Isolated component origin

Local Yard pages on `127.0.0.1` or `localhost` use the browser's
`feishu-preview.localhost` address on the same port. The server exposes
only `/preview` and its Selector and member-card modes on that host, with no
Yard API or session transport.
For remote Yard, configure `AGENTS_FEISHU_DOCUMENT_ORIGIN` with a separate
HTTPS origin and forward it to the same Yard server, preserving the Host
header and the `/preview` query string. The browser must be able to reach
both origins. The frames load Feishu's pinned SDKs. Yard sends a fresh
signature bound to the component URL; the token and signing ticket stay
on the server.

Yard narrows previously granted extra scopes before use. Tokens stay in
`AGENTS_DATA_DIR/feishu-connection.json` (mode `0600`) and are not passed to
Codex or other hosts. Disconnect removes the local credentials; revoke
the app's grant in Feishu to remove its authorization there as well.
The integration does not require a Feishu CLI login, MCP server, or desktop app.

If Calendar, My tasks and Full search fail together while Settings still
shows a connection, check the Yard log for `stage: token-refresh`. A
`connection-reset` while using an HTTPS proxy points to the network path
to `accounts.feishu.cn`. If that host works directly and your network
permits it, append `accounts.feishu.cn` to the Yard service's existing
`NO_PROXY` list and restart Yard. Keep any other exclusions in the list.
