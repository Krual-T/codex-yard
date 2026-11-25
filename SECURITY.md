# Deployment boundaries

This is a personal development workspace with access to the connected user's files, terminals, and Codex sessions. Run it as a user whose resources you intend to expose to the workspace.

The HTTP server binds to loopback and validates Host, Origin, and WebSocket requests. Those checks protect request boundaries; they do not provide user authentication. Remote access requires a private network or an authenticated HTTPS reverse proxy. Set `AGENTS_PUBLIC_ORIGIN` to that exact origin. Do not put an unauthenticated public proxy in front of the server.

Embedding defaults to the same origin. `AGENTS_EMBEDDING_ORIGINS` explicitly trusts the listed HTTP/HTTPS origins to embed this instance, including its file and terminal controls. Use it only on a development preview when the parent is trusted with the same account's access. It permits cross-site iframe document navigation from those parents while retaining the instance's API and WebSocket origin checks; wildcards and URL paths are rejected.

With this node's Tailscale HTTPS public origin, explicitly opened loopback development sites receive temporary, tailnet-accessible HTTPS forwarding entries. Their proxies permit framing by the configured Yard parent while preserving other CSP directives and checking request Host and Origin. Existing tailnet access permissions remain the access boundary; preview URLs have no separate login, and same-node ports share browser cookies. HTTPS upstream certificate validation remains enabled. External sites retain their embedding policies. See [preview isolation and cleanup](docs/development-previews.md).

Keep `.local/`, `.env`, Codex state, SSH identities, browser pairing tokens, runtime logs, and screenshots containing real conversations outside version control. Only the fixed upstream App resources under `vendor/codex-app/` are tracked; personal configuration and cached service responses must not be added there. Data directories and tool sockets are private to the running user.

Office editing uses a separate same-origin POST endpoint for explicitly saving an opened XLSX or PPTX file, up to 10 MiB. Each save revision is bound to its host, path and loaded content for 30 minutes. A changed source, replayed revision or concurrent save returns a conflict; symlink targets are rejected. This path does not broaden the attachment RPC's write permissions. Source-version checking precedes the daemon write; external programs do not participate in a shared filesystem transaction.

Chrome pairing grants access to the selected browser session. Pair only a browser you intend to use with the workspace, approve its native debugging prompt, and disconnect the companion when finished.

Use GitHub private vulnerability reporting for sensitive reports when it is enabled on the repository. Public issues should contain reproducible steps with synthetic data, without credentials or private conversation content.
