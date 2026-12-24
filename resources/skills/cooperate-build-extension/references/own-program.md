# A program of the extension's own

Most extensions are a panel and their declared data: no program of their own. Read this file only
when the extension needs one.

## When to use one

Give the extension a program (the manifest's `server`) only when the panel can't do the work:

- it must run something outside the panel: a command-line tool, a long job, a library that needs
  Node;
- it must keep working while no panel is open;
- it must hold a secret the page must never see.

Everything else stays in the panel and its declared data. A program is one more thing to start,
check and keep working, on whichever computer holds the workspace.

## The manifest

```json
"server": { "command": "node server.mjs", "readyPath": "/health", "portEnv": "PORT" }
```

- `command` is run in the extension's folder.
- The panel's requests reach the program with `Authorization: Bearer <token>` (the token below):
  refuse any request without it.
- The program listens on `127.0.0.1` at the port in `PORT` (or the variable `portEnv` names).
- It answers `readyPath` (default `/health`) once it is ready. Until then the panel isn't shown.
- With a `server`, every request the panel's page makes goes to the program, and the program serves
  the page too. Declare the scopes it calls in `cateApi`, as a panel does (`references/manifest.md`).

## What the program is given

| Variable | What it holds |
|---|---|
| `{{brand.pinned.envPrefix}}API` | The address to call the API at. |
| `{{brand.pinned.envPrefix}}TOKEN` | The token for those calls: send it as `Authorization: Bearer <token>`. |
| `WORKSPACE_ROOT` | The workspace's folder. |
| `PORT` | The port to listen on. |
| `HOST` | `127.0.0.1`: never listen on another address. |

Read them when the program starts. Never write the token to a file, a log or a page.

## Calling the API: the answer's shape

Each call is one `POST` to `{{brand.pinned.envPrefix}}API` with a JSON body
`{ "method": "<method>", "args": { … } }`. The method is the wire name of a call the panel makes on
`window.{{brand.pinned.extensionGlobal}}`, with the wire prefix in front, so the panel's
`storage.get(key)` is `"cate.storage.get"` with `{ "key": … }`. The scope it needs is declared in
`cateApi`.

The answer is always an object, never the value itself:

- **success:** `{ "result": … }`. The value is in `result`.
- **failure:** `{ "error": … }`, such as `{ "error": "unauthorized" }` for a missing or wrong token.
  A refusal can also come back as a `result` of `{ "ok": false, "code": …, "message": … }`.

Reading the answer as the value (a list where `{ "result": [...] }` came back) is the usual
mistake. Use this helper, which returns `result` and throws on everything else:

```js
// api.mjs: the program's one way to call the API.
const address = process.env['{{brand.pinned.envPrefix}}API']
const token = process.env['{{brand.pinned.envPrefix}}TOKEN']

export async function call(method, args = {}) {
  const response = await fetch(address, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ method, args }),
  })
  const answer = await response.json().catch(() => ({ error: `HTTP ${response.status}` }))
  if ('error' in answer) throw new Error(`${method}: ${answer.error}`)
  const { result } = answer
  if (result && typeof result === 'object' && result.ok === false) throw new Error(`${method}: ${result.message ?? result.code}`)
  return result
}
```

## Check the API once before calling it done

Unit tests of the program's own logic don't show that it can reach the API. Before you call the
extension done, have the program make **one real call whose answer it reads**, such as
`await call('cate.storage.keys')`, and see the value come back (in `extension_logs`, or on the
panel). If it throws, fix the address, the token, the declared scope or the way the answer is read,
then check again. Do this in "Check before the user sees it", with the other checks.

## When something changes elsewhere

The same extension can be open on more than one screen, and the program can save while a panel is
open. Data saved on one screen must show on the other while both are open. So a panel never keeps
its own copy as the truth:

- for its declared data, subscribe with `window.{{brand.pinned.extensionGlobal}}.data.onChange(cb)` and draw
  what changed (`references/panel.md`, "Live changes");
- for values kept with `storage.set`, subscribe with
  `window.{{brand.pinned.extensionGlobal}}.storage.onChange(cb)` and read the key again;
- update from these, not from your own save: one path, so every screen shows the same.

Unsubscribe when the panel unmounts. Never reload the page to show a change: that would lose
what the user is typing.
