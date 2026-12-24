---
name: {{brand.pinned.skillPrefix}}extension
description: Build and test a {{brand.name}} extension, a web panel (optionally backed by a local server) that runs on {{brand.name}}'s canvas. Use when the user wants to create or scaffold a {{brand.name}} extension, add a panel to {{brand.name}}, work with the extension manifest, cateApi scopes, or the window.{{brand.pinned.extensionGlobal}} host API.
user-invocable: true
---

# Authoring {{brand.name}} Extensions

A {{brand.name}} extension adds panels to {{brand.name}}'s infinite canvas by shipping a **web
frontend**, optionally plus a **local server process**. Panels render in
isolated webviews and talk to {{brand.name}} only through the injected `window.{{brand.pinned.extensionGlobal}}`
bridge, gated by manifest-declared scopes.

Two shapes:

- **Frontend-only** (default): static web assets. {{brand.name}} serves them and injects
  the `{{brand.pinned.extensionGlobal}}` bridge. No process, port, token, or lifecycle. Best for viewers,
  editors, formatters, dashboards over `{{brand.pinned.extensionGlobal}}.storage`.
- **Server-backed**: also ships a local server for full OS access (filesystem,
  processes, network). {{brand.name}} spawns **one server per extension per workspace**;
  every panel webview of that extension connects to it (n:1).

The `{{brand.pinned.skillPrefix}}build-extension` skill carries a complete reference extension (panel,
data model and tests) to read as a live example.

## Creating a new extension: where to start

Scaffold the extension in its own folder (any folder holding a
`manifest.json`): in the current workspace for workspace-local tools, or
wherever the user keeps their tools. Theme it from `{{brand.pinned.extensionGlobal}}.theme.get()` (see
Theming). The day-to-day loop is `extension add`, then `extension reload`
(see Local development loop).

## Project anatomy

Minimal frontend-only extension (build tool optional; plain static files work):

```
extensions/acme.example/
  manifest.json          # required, see below
  README.md              # what it does, for the people who use it
  package.json           # only if it needs a build: must expose "build" script
  index.html             # or src/ + vite build -> dist/index.html
  src/
    main.ts
    cate-host.d.ts       # typings for window.{{brand.pinned.extensionGlobal}}
```

## Manifest (`manifest.json`)

```json
{
  "id": "acme.example",
  "name": "Example",
  "category": "development",
  "description": "One-line description.",
  "frontend": "dist/index.html",
  "panels": [
    { "id": "main", "label": "Example", "icon": "<svg …>…</svg>",
      "defaultSize": { "width": 600, "height": 400 } }
  ],
  "server": { "command": "node dist/server.js", "readyPath": "/health", "portEnv": "PORT" },
  "cateApi": ["storage", "theme"]
}
```

| Field | Rules |
| --- | --- |
| `id` | Required. Must match `^[A-Za-z0-9][A-Za-z0-9._-]*$` (it becomes a filesystem path). Convention: `publisher.name`, e.g. `acme.example`. Invalid id rejects the whole manifest. |
| `name` | Display name; falls back to `id`. |
| `version` | Don't write it. `extension add` numbers versions itself (1, 2, 3, …), writes the number here and overwrites anything you put there. |
| `category` | Functional group: `ai`, `development`, `data`, `design`, `productivity`, `communication`, `sales`, `other`. Pick by what the extension is *for*, not how it is built. Missing or unknown files it under **Other**. |
| `panels` | Required, non-empty. Every panel needs non-empty `id` and `label` or the whole manifest is rejected. `icon` is an inline SVG string. `defaultSize` needs both numbers. |
| `frontend` | Entry HTML for frontend-only extensions. Ignored when `server` is present (the server serves its own frontend). |
| `server` | Optional; makes the extension server-backed. `command` required; `readyPath` defaults to `/health`, `portEnv` to `PORT`. |
| `cateApi` | Scopes the extension uses (see next section). |
| `description` | Optional one-line description. |

## Scopes (`cateApi`)

Host-enforced, **default-deny**: any `{{brand.pinned.extensionGlobal}}.*` call outside the declared scopes
returns `{ error: 'scope-denied' }`. A bare namespace grants its sub-scopes
(`editor` grants `editor.read` + `editor.write`). Declare the minimum; scopes
are shown to the user as the extension's permissions.

| Scope | Unlocks |
| --- | --- |
| (none) | `{{brand.pinned.extensionGlobal}}.version`, `{{brand.pinned.extensionGlobal}}.panel.id`, `{{brand.pinned.extensionGlobal}}.panel.setTitle` |
| `workspace.read` | `{{brand.pinned.extensionGlobal}}.workspace.get()` |
| `theme` | `{{brand.pinned.extensionGlobal}}.theme.get()` |
| `ui` | `{{brand.pinned.extensionGlobal}}.ui.notify()` |
| `editor.read` | `{{brand.pinned.extensionGlobal}}.editor.*` except `openFile` |
| `editor.write` | `{{brand.pinned.extensionGlobal}}.editor.openFile()` |
| `storage` | `{{brand.pinned.extensionGlobal}}.storage.*` |
| `canvas` | `{{brand.pinned.extensionGlobal}}.canvas.createPanel()` |
| `panel` | `{{brand.pinned.extensionGlobal}}.panel.list()` / `focus()` / `close()` (steer panels beyond your own) |
| `files.drop` | `{{brand.pinned.extensionGlobal}}.files.onDrop()` |
| `agent` | `{{brand.pinned.extensionGlobal}}.agent.*` (plus first-use user consent per app session; one run at a time per extension, concurrent runs get `{ error: 'agent-busy' }`) |
| `browser` | `{{brand.pinned.extensionGlobal}}.browser.*` (plus first-use user consent per app session; acts on the user's real logged-in browser session) |

There is no `terminal` scope for extensions: `cate.terminal.*` (read a terminal
panel's screen, send keystrokes) serves the first-party `{{brand.pinned.cliCommand}}` CLI only and
returns `{ error: 'terminal-first-party-only' }` for extension callers.

## Host API (`window.{{brand.pinned.extensionGlobal}}`)

The complete surface today. Canonical typings: `src/shared/extension-host-api.d.ts`
in the {{brand.name}} repo; copy it into the extension's `src/` for typings. Trust
the `.d.ts` over any prose docs.

```ts
{{brand.pinned.extensionGlobal}}.version(): Promise<number>                    // API version int, feature detection
{{brand.pinned.extensionGlobal}}.panel.id: string                              // this panel instance's id (readonly)
{{brand.pinned.extensionGlobal}}.panel.setTitle(title: string): Promise<void>
{{brand.pinned.extensionGlobal}}.panel.list() => [{ panelId, type, title, focused, filePath?, url? }]  // panels across windows
{{brand.pinned.extensionGlobal}}.panel.focus(panelId)                          // reveal/focus a panel
{{brand.pinned.extensionGlobal}}.panel.close(panelId)                          // close without revealing first

{{brand.pinned.extensionGlobal}}.workspace.get(): Promise<{ rootPath, branch, worktree }>   // branch/worktree may be null
{{brand.pinned.extensionGlobal}}.theme.get(): Promise<{ id, type: 'dark'|'light', app, terminal }>

{{brand.pinned.extensionGlobal}}.editor.openFile(path, { line?, column? })     // path confined to workspace root
{{brand.pinned.extensionGlobal}}.canvas.createPanel(type, {                    // type: 'browser' | 'editor' | 'extension'
  position?: { x, y },                             // omit to follow the user's placement setting
  url?, filePath?,                                 // filePath confined to workspace root
  extensionId?, extensionPanelId? })               // 'extension': panelId required, id defaults to caller
{{brand.pinned.extensionGlobal}}.ui.notify(message, level?: 'info'|'warn'|'error')

{{brand.pinned.extensionGlobal}}.files.onDrop(cb): () => void                  // cb([{ name, path, text, size?, truncated? }])
                                                   // host reads the files; path may be null (OS drops);
                                                   // text is UTF-8, capped (truncated flags over-cap)

{{brand.pinned.extensionGlobal}}.storage.get/set/delete/keys                   // extension-scoped JSON KV
{{brand.pinned.extensionGlobal}}.storage.panel.get/set                         // panel-scoped slice, keyed by {{brand.pinned.extensionGlobal}}.panel.id
{{brand.pinned.extensionGlobal}}.storage.onChange(cb): () => void              // external edits + writes from other panels

{{brand.pinned.extensionGlobal}}.agent.open({ resume? }) => { sessionId } | { error }
{{brand.pinned.extensionGlobal}}.agent.send(sessionId, prompt) => { text, message } | { error }
{{brand.pinned.extensionGlobal}}.agent.dispose(sessionId)                      // no one-shot run: compose open -> send -> dispose
{{brand.pinned.extensionGlobal}}.agent.cancel()                                // abort this extension's in-flight turn

{{brand.pinned.extensionGlobal}}.browser.open({ url, panelId? }) => { panelId, url }   // point a panel at url (or open one)
{{brand.pinned.extensionGlobal}}.browser.reload({ panelId? }) => { ok: true }
{{brand.pinned.extensionGlobal}}.browser.screenshot({ panelId? }) => { path }  // host filesystem path (OS temp dir)
{{brand.pinned.extensionGlobal}}.browser.snapshot({ panelId? }) => { url, title, refs: [{ ref, role, name, value? }] }
{{brand.pinned.extensionGlobal}}.browser.click({ ref, panelId? }) => { ok: true }      // ref from a recent snapshot
{{brand.pinned.extensionGlobal}}.browser.type({ ref, text, panelId? }) => { ok: true }
{{brand.pinned.extensionGlobal}}.browser.wait({ panelId?, timeoutMs? }) => { url, title, loading: false }  // load settled (cap 8s)
{{brand.pinned.extensionGlobal}}.browser.press({ key, ref?, panelId? }) => { ok: true }   // TRUSTED key input (Enter submits)
```

When you open a canvas browser to check an extension, choose the initial window
size with `browser_open`'s `size: { width, height }` or
`{{brand.pinned.cliCommand}} browser new-panel <url> --size WIDTHxHEIGHT`.
Group related reference pages in that window with
`{{brand.pinned.cliCommand}} browser new-tab <url> --panel <panel-id>`. Open a
second window when the user needs both pages visible at once.
Extension code uses the Host API arguments listed above.

Agent turns are long-lived (minutes); they resolve on the agent's terminal
`agent_end`. Do not wrap them in short timeouts.

`{{brand.pinned.extensionGlobal}}.storage` persists as hand-editable JSON under
`<project>/{{brand.pinned.projectDirName}}/extensions/<extensionId>/`. Frontend and server share the same
store, so it is the supported channel for cross-panel and panel-to-server
state. JSON-serializable values only; anything large or binary belongs in a
server-backed extension's own filesystem.

## Theming

Declare the `theme` scope, read `{{brand.pinned.extensionGlobal}}.theme.get()` when the panel loads and
when the theme changes, and map it onto your CSS variables so the panel
matches {{brand.name}}'s light and dark themes. The
`{{brand.pinned.skillPrefix}}build-extension` skill covers looking and behaving like part of
{{brand.name}}.

## Server-backed contract

Only relevant when the manifest has `server`. {{brand.name}} injects env on spawn:

- `PORT`: free port to listen on. `HOST=127.0.0.1`: the server **must** bind
  this, never `0.0.0.0` (a wider bind exposes it on the network and defeats
  the token gate).
- `{{brand.pinned.envPrefix}}TOKEN`: shared secret; require it on every panel connection.
- `{{brand.pinned.envPrefix}}API`: token-gated local HTTP/WS endpoint for server-side reverse-API
  calls and event streams.
- `WORKSPACE_ROOT`: the workspace the server belongs to.

Lifecycle: lazy spawn on first panel open per `(extensionId, workspace)`; {{brand.name}}
probes `readyPath` before loading the webview (timeout/exit shows captured
stderr + Restart). Many panels share the one server: route state and events by
`{{brand.pinned.extensionGlobal}}.panel.id`, treat panel open/close as join/leave, and survive panel
remounts (dock moves) without dropping state. When the last panel closes there
is a ~30s grace window, then SIGTERM/SIGKILL. Crashes auto-restart with backoff
(2 attempts per 60s), then require a manual restart.

## Local development loop

An in-progress extension runs by installing its folder (the one containing
`manifest.json`; build first if it needs `dist/`):

1. `{{brand.pinned.cliCommand}} extension add <folder> --notes "<summary>"` (the `extension_add` tool's
   `notes` argument in a chat). Use one to five lines of up to 160 characters each, with one major
   change per line. Cover behavior, fixes, and compatibility. Leave out routine implementation
   details and attempts that never installed. {{brand.name}} records the notes with the version that
   successfully installs.
   {{brand.name}} checks the folder and names every problem it finds. A new
   extension, or one that gains access, waits for the user to approve it: on
   the card in the chat, or, when you work from a terminal, under Needs input.
   From a terminal no card appears: `{{brand.pinned.cliCommand}} extension add` answers `pending` and
   the request waits there, so don't wait for a card. Then it is installed for
   every workspace, as the next whole-number version, which {{brand.name}}
   writes into the folder's `manifest.json` itself.
2. Check it: `{{brand.pinned.cliCommand}} extension screenshot <id>` renders it off-screen, and
   `{{brand.pinned.cliCommand}} extension logs <id>` shows what its panels and server reported.
3. `{{brand.pinned.cliCommand}} extension reload <id>` reloads every open panel of it in place, and
   restarts its server if it has one.

What runs is the copy {{brand.name}} took of the folder at `extension add`, not
the folder itself. So editing files changes nothing a panel shows: after each
change, `extension add` again, check, then `extension reload`. Unchanged code
comes back as `unchanged` and keeps its version.

Before modifying an installed extension, read `{{brand.pinned.cliCommand}} extension history <extension>`
or use `extension_history` in chat. Use the same command when the user asks what changed. Follow the
returned cursor for older versions, and say when a version has no summary or predates recording.

A server-backed extension's `node_modules` is copied with it, so install its
dependencies before `extension add`. When you add, remove or upgrade a package
afterwards, run `extension add` again: changed dependencies are installed as
the next version, even when none of your own files changed.

Settings -> Extensions lists what is installed and removes it. It has no way
to add a folder or a catalog; only `extension add` installs. The
`{{brand.pinned.skillPrefix}}build-extension` skill has the whole loop, with what to check at each
step.

Write tests where logic allows (vitest is the convention), and give the
extension a `typecheck` script against the host typings.

For updates: bump `version` in `package.json` only. Leave the `version` in
`manifest.json` as `extension add` last wrote it: {{brand.name}} numbers
versions itself and overwrites that field, so never set or bump it by hand.

## Checklist

- `id` matches `^[A-Za-z0-9][A-Za-z0-9._-]*$`; `panels` non-empty, each with
  `id` + `label`.
- `cateApi` is minimal; no bare namespace when one sub-scope suffices.
- Frontend degrades gracefully when a call returns `{ error: 'scope-denied' }`
  or `undefined` (older hosts); gate features on `{{brand.pinned.extensionGlobal}}.version()`.
- Theme scope declared and `initTheme()` wired, so the panel matches light and
  dark themes.
- Server (if any): binds `HOST`, honors `PORT`, rejects connections without
  `{{brand.pinned.envPrefix}}TOKEN`, routes per-panel state by `{{brand.pinned.extensionGlobal}}.panel.id`, and tolerates
  panels joining/leaving without restarting.
- `files.drop` users also handle native webview `drop` events as a fallback
  for windows where the host overlay is not active.
- `extension add` accepts the folder and `extension screenshot` shows the panel.
