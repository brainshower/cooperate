---
name: {{brand.pinned.skillPrefix}}cli
description: Drive {{brand.name}} browser, terminal, editor, panel, and coding-agent orchestration surfaces from a {{brand.name}} terminal. Browser page automation uses native agent-browser command syntax.
user-invocable: true
---

# {{brand.name}} CLI

Run `{{brand.pinned.cliCommand}} --help` to see the installed extensions. You can look again at any time. Use `{{brand.pinned.cliCommand}} <extension> --help` for its actions and `{{brand.pinned.cliCommand}} <extension> <action> --help` before calling one.

`{{brand.pinned.cliCommand}}` is available inside {{brand.name}} terminals and agent shells. It talks to the
current workspace and requires the relevant Settings → CLI permission.

Start by listing panels:

```bash
{{brand.pinned.cliCommand}} panel list
```

This lists the visible panels in the current workspace across {{brand.name}} windows,
including extension panels such as Mermaid. Use it when asked what is open on
the canvas. Each row identifies a panel by ID, type, and title; it does not
reveal an extension panel's contents.

When the user explicitly asks to see something, use `{{brand.pinned.cliCommand}} show <kind> <id> [item-id-or-line]`.
Kinds are `panel`, `board`, `map`, `extension`, `artifact`, `terminal`, `browser`, and `file`. For a board or map,
give its id and optionally the card or node id; for an extension, give the item id
and optionally its record id; for a terminal, give its panel id and text to find;
for a browser, give its panel id and a current snapshot ref (browser control permissions apply);
for a file, give its workspace path and optionally a
line number; for a video or audio file, optionally a time (`{{brand.pinned.cliCommand}} show file rec/call.mp4 0:05:03`), which shows the
player paused there. Inspect the result: an unconfirmed item must not be described as shown.
Pi chats can use `show_target` with the same identifiers; successful supported targets leave a link
the user can click to show them again. Find the target first;
never change its saved data to highlight it.

Before writing to a panel, claim it. A successful claim also makes it the
current target for the calling actor:

```bash
{{brand.pinned.cliCommand}} panel claim 1a2b3c4d
{{brand.pinned.cliCommand}} panel claim 1a2b3c4d --name research
{{brand.pinned.cliCommand}} panel claims
{{brand.pinned.cliCommand}} panel release 1a2b3c4d
{{brand.pinned.cliCommand}} panel release --all
```

Claims are exclusive and session-scoped. Reads do not require a claim; writes
such as click, type, navigate, close, and rename do. `claims` marks the current
target. A released current target is cleared rather than moved to another claim.

Targeting is a separate, per-actor default and does not require a claim:

```bash
{{brand.pinned.cliCommand}} panel set 1a2b3c4d
{{brand.pinned.cliCommand}} panel current
```

The target is isolated by actor, so other agents keep their own targets. Short
ids and panel names are accepted. Use `--panel <id>` only as a one-command
override; it takes precedence over the current target. Clear the
target when you want subsequent commands to require `--panel`:

```bash
{{brand.pinned.cliCommand}} panel clear
```

Targets can point to any visible native panel, including a panel claimed by
another actor. That does not grant write access. There is no focused, grouped,
first-panel, or first-claim fallback: without `--panel` or a current target,
browser and terminal commands fail and list the caller's claims.

## Permissions

Every `{{brand.pinned.cliCommand}}` command is gated by a cell in Settings → CLI, and the browser is
split across three of them:

- **Read** — `read`, `snapshot`, `a11y`, `get`, `is`, `console`, `errors`,
  `screenshot`, `vitals`, `wait`. On by default.
- **Navigate** — `open`, `navigate`, `new-panel`, `new-tab`, `select-tab`,
  `close-tab`, `viewport`, `resize`, and `back` / `forward` / `reload`. On by
  default.
- **Control** — `click`, `fill`, `type`, `press`, `eval`, `cookies`, `storage`,
  and everything else that acts on the page. **Off by default.**

So assume you cannot act on a page. Plan research around reading and
navigating, and do not open a task by filling a form. A denied command exits
non-zero and names the cell it needs:

```
browser-control-disabled: enable Browser → Control in {{brand.name}} Settings → CLI
```

That is a settings change only the user can make. Ask for it, say what you were
trying to do, and offer the read-only alternative. Do not try to smuggle an
acting command inside a reading one — the envelope is classified from the argv,
so acting verbs still resolve to Control wherever they are submitted.

Read-only is not crippled. `{{brand.pinned.cliCommand}} search`, `{{brand.pinned.cliCommand}} browser open`,
`{{brand.pinned.cliCommand}} browser navigate`, `{{brand.pinned.cliCommand}} browser back`, and `{{brand.pinned.cliCommand}} browser read` are a
complete research loop and all work with Control off. `{{brand.pinned.cliCommand}} search` has its own
surface (Settings → CLI → Search), separate from Browser.

## Browser workflow

Inspect, act, wait, then inspect again:

```bash
{{brand.pinned.cliCommand}} panel set 1a2b3c4d
{{brand.pinned.cliCommand}} browser navigate https://example.com
{{brand.pinned.cliCommand}} browser snapshot -i
{{brand.pinned.cliCommand}} browser fill @s1e2 user@example.com
{{brand.pinned.cliCommand}} browser click @s1e3
{{brand.pinned.cliCommand}} browser wait --url '**/dashboard'
{{brand.pinned.cliCommand}} browser snapshot -i
```

Page commands after `{{brand.pinned.cliCommand}} browser` use agent-browser's native argv directly:

```bash
{{brand.pinned.cliCommand}} browser snapshot -i --compact
{{brand.pinned.cliCommand}} browser get text @s1e4
{{brand.pinned.cliCommand}} browser find role button click
{{brand.pinned.cliCommand}} browser fill '#email' user@example.com
{{brand.pinned.cliCommand}} browser press Enter
{{brand.pinned.cliCommand}} browser scroll down 600
{{brand.pinned.cliCommand}} browser screenshot --full
{{brand.pinned.cliCommand}} browser console
{{brand.pinned.cliCommand}} browser errors
```

Do not use agent-browser's `open` semantics by assumption. A bare `browser
open` creates a new Agent-jar panel, claims it for the calling actor, and makes
it current. Add `--no-claim` to create the panel without claiming it, or
`--name <name>` to give it an optional unique name. When `--panel` addresses an
existing panel, `browser open` opens a new browser tab in that panel's window.
Use `navigate` to replace the page in the addressed tab:

```bash
{{brand.pinned.cliCommand}} browser open https://separate.example --name research --size 1280x800
{{brand.pinned.cliCommand}} browser open https://second.example --panel 1a2b3c4d
{{brand.pinned.cliCommand}} browser navigate https://replacement.example
{{brand.pinned.cliCommand}} browser new-panel https://example.com --size 1280x800
{{brand.pinned.cliCommand}} browser close --panel 1a2b3c4d
```

Group related pages in tabs of one window when the user will browse them in
turn. Open the first page at a size that works for the group, then pass a
panel ID from that window to each `browser new-tab` call. Use separate windows
when pages need to be visible side by side or belong to independent tasks.
Choose each new window's size for the comparison and leave room for the other
panels on the canvas.

For example, open product documentation and add its API reference in a tab:

```bash
{{brand.pinned.cliCommand}} browser new-panel https://example.com/docs --size 1280x800 --json
{{brand.pinned.cliCommand}} browser new-tab https://example.com/api --panel <panel-id>
{{brand.pinned.cliCommand}} browser tabs --panel <panel-id>
```

Use the first command's returned panel ID in the next two commands. Tabs
share the outer window size. Set `--size` when creating the window.

`browser new-panel` remains a compatibility alias for bare `browser open`.
Both accept `--size WIDTHxHEIGHT` for the initial canvas window. The default is
1100×750 and the minimum is 360×300. Use `browser viewport` to set the page's
responsive viewport and `browser resize` to resize an existing canvas window.
`browser close` requires the caller's claim and destroys the panel; omitting
`--panel` closes the caller's current browser target.

{{brand.name}} owns browser identity and presentation. Native session/CDP switching,
native tab management, upload/download paths, batch, setup, servers, and browser
startup flags are unavailable. Use {{brand.name}}'s lifecycle commands:

```bash
{{brand.pinned.cliCommand}} browser tabs
{{brand.pinned.cliCommand}} browser new-tab [url]
{{brand.pinned.cliCommand}} browser select-tab <id>
{{brand.pinned.cliCommand}} browser close-tab <id>
{{brand.pinned.cliCommand}} browser viewport desktop
{{brand.pinned.cliCommand}} browser viewport mobile
{{brand.pinned.cliCommand}} browser viewport 1024 768
{{brand.pinned.cliCommand}} browser viewport compact
{{brand.pinned.cliCommand}} browser resize 640 480
```

`{{brand.pinned.cliCommand}} browser tabs` lists the browser tabs in that window. Their IDs are panel IDs.
`new-tab` opens and selects a tab in the window and returns its ID.
`select-tab` and `close-tab` accept an exact ID or a unique prefix among the
visible browser tabs in that window. Panel access and claims apply to each tab.

The default compact viewport renders at 75% scale. Responsive viewport size and
canvas panel size are independent. `resize` applies only to canvas panels and
has a 360×300 minimum.

Snapshots come from agent-browser's accessibility tree. {{brand.name}} wraps engine refs
with an observation revision, for example `@s1e4`. A new snapshot invalidates
older refs; take a fresh snapshot instead of retrying `stale-ref`.

Agent actions display a persistent cursor/highlight in the browser panel. Each
tab has its own claim. The user can bring the tab into view, focus it, scroll,
select text, or click ordinary page content while you keep the claim. Following
a link, editing a field, changing a form control, submitting a form, manually
reloading, or explicitly taking control hands the claim to the user.

With the tab still claimed and Browser → Navigate enabled, refresh it in place
with `{{brand.pinned.cliCommand}} browser reload --panel <panel-id>`. If the
command fails, report the error for that tab. On `claim-held-by-human`, use the
claim-return workflow below if you still need the tab. Describe a specific
takeover action only when you have evidence of it.

Screenshots are saved to a {{brand.name}}-managed temporary path and the CLI
prints that path.

### Searching a loaded page

For one fact on a long page, search first and read only a matching section:

```bash
{{brand.pinned.cliCommand}} browser search pricing --limit 5 --panel 1a2b3c4d
{{brand.pinned.cliCommand}} browser read --section '<handle from a hit>' --panel 1a2b3c4d
{{brand.pinned.cliCommand}} browser search cost seats --refresh --panel 1a2b3c4d
```

Search uses keyword matching. Choose terms likely to appear on the page and try
variants such as `pricing`, `cost`, or `seat`. Hits are ranked and carry a section
handle, label, score and short snippet; `--json` returns structured hits with the
panel ID and URL. The default limit is 5; use 1–20 to bound the number of hits.
No matches is a successful search.

Search caches a snapshot of the loaded page in memory. Use `--refresh` after
content changes without navigation; refresh invalidates earlier handles. The
snapshot expires after 15 minutes idle and is purged on navigation, reload, tab
changes or close; size limits can also evict it. After `stale-section`, search
again for new handles. Search and read wait up to 10 seconds for a page that is
still loading. A search of a page that hasn't finished by then answers `page-loading`;
a read returns what is there, marked `stillLoading`. No page
Markdown is saved in the workspace.

Section reads return at most 4,000 Unicode characters. `--section` and
`--selector` cannot be combined. Ordinary `{{brand.pinned.cliCommand}} browser read` still returns the
whole readable page; use it when you need the complete document. Search and
section reads are Read-tier commands and work with Control off.

### Reading a page

`{{brand.pinned.cliCommand}} browser read` extracts the page that is already loaded and prints it as
Markdown. It is a Read-tier command, so it works with Control off.

```bash
{{brand.pinned.cliCommand}} browser navigate https://example.com/docs
{{brand.pinned.cliCommand}} browser read
{{brand.pinned.cliCommand}} browser read --selector '#main'
{{brand.pinned.cliCommand}} browser read --panel 1a2b3c4d
```

Output is a size report, a blank line, then the Markdown body, so the counts can
be read without the page:

```
chars: 8214
tokens: 2103

# Example docs
…
```

Nothing is truncated — the counts describe what was printed. A page with no
extractable content prints `empty: <reason>` and exits 4, which is
distinguishable from both success and a transport failure.

`--selector` narrows extraction to one subtree. Unlike agent-browser's own
`read`, {{brand.name}}'s takes no URL and never fetches: navigate first, then read. Use
`read` for a page's content and `snapshot` for the element refs you act on.

### The Agent jar, login walls, and bot checks

{{brand.name}} keeps two persistent cookie jars. A browser panel **you** create — through
`{{brand.pinned.cliCommand}} panel create browser`, bare `{{brand.pinned.cliCommand}} browser open`, `{{brand.pinned.cliCommand}} browser new-panel`,
or any other `{{brand.pinned.cliCommand}}`
command — runs in the **Agent jar**, separate from the user's signed-in jar. It
may retain sessions the human deliberately grants by logging in within an Agent
panel. Signed-in panels are invisible to agents and cannot be listed, found, or
read.

Every agent-opened panel shares one Agent jar. A human login there serves every present and future agent until signed out in Browser settings. There is no verb to borrow, copy or merge cookies.

So expect sign-in walls, paywalls, consent gates, and intermittent bot checks
(such as a "Just a moment..." page) on pages a logged-in user would sail through.
When `read` reports `reason: bot-challenge`, do not retry or open another browser. Say the page is gated for the Agent jar
rather than reporting the interstitial as the page's content.

You cannot change this. No `{{brand.pinned.cliCommand}}` verb moves a panel between jars — that is a
click on the session pill in the panel's own toolbar, which reads `Agent` or
`Signed in`, and only the user can make it.

Ask the human to complete a login or clear the bot check in that same panel:

```bash
{{brand.pinned.cliCommand}} ask --reason acquire --panel <id> "Log in to the archive"
```

Ask once. The human enters credentials or clears the check directly in the page and selects Done or Decline
in {{brand.name}}'s banner. Credentials stay in the page and never pass through the ask,
its JSON result, or agent-visible output. On `accept`, take a fresh snapshot and retry the read
once in the same panel; if it remains blocked, defer the site and report it. On `decline`, use
another source and report the blocked page.

## Working a board

A board is a folder containing `board.yaml`, Markdown cards, and `.history/`.
Use `{{brand.pinned.cliCommand}} board create Plan --temporary` for disposable agent tasks. On a successful `agent return --outcome done`, a finished temporary scratch board is archived unless the person contributed or kept it. Omit the flag for deliverables.

Create a private scratch board with `{{brand.pinned.cliCommand}} board create Plan`, or a project-tree
board with `{{brand.pinned.cliCommand}} board create Plan --at docs/plan`. Project-tree boards default
to workspace-readable. Writes still require participation. Add
`--description "What it is for"` so other agents can tell what the board is
for; `{{brand.pinned.cliCommand}} board settings <board> --description …` changes it later.

```bash
{{brand.pinned.cliCommand}} board list
{{brand.pinned.cliCommand}} board join Plan --narrative "The human assigned me to compare these sources."
{{brand.pinned.cliCommand}} board show Plan
{{brand.pinned.cliCommand}} board next Plan --json
{{brand.pinned.cliCommand}} board comment <card-id> "Found the primary source at …"
{{brand.pinned.cliCommand}} board move <card-id> Done
```

Use `board next` to claim the next unassigned card atomically; don't infer a
claim from a previous `show`. Comment findings, then move your card to the
terminal column. Only the owner or human can assign work to another actor,
invite participants, or change board settings. A join request returns immediately
with an Interrupt id; participation starts only after the human accepts it.

`{{brand.pinned.cliCommand}} board --help` lists editing, ordering, dependency, archive, membership,
column, settings and relocation commands. Relocate moves the complete folder and
reports its resulting class and visibility. Delete is human-only; archive keeps
history and can be restored.

Move one card or an ordered group with optional placement:

```bash
{{brand.pinned.cliCommand}} board move <card-id> --position 2
{{brand.pinned.cliCommand}} board move --cards <card-id-1> <card-id-2> --column Done --position top
```

Omit the column to reorder within the current column. Mixed source columns
require a destination. Positions are top, bottom, or a 1-based number after
removing the selected cards. Groups keep request order and commit together;
omitted position appends. Supply a column or position. The existing
`move <card-id> <column>` and `reorder <card-id> --position …` forms still work.

## Working a map

Maps contain nodes rather than kanban cards. Create a private map with
`{{brand.pinned.cliCommand}} map create Research`, or a workspace-readable project-tree map with
`{{brand.pinned.cliCommand}} map create Research --at docs/research`. Creators have immediate access.
`--description` on `create` or `settings` says what the map is for.

```bash
{{brand.pinned.cliCommand}} map list
{{brand.pinned.cliCommand}} map join Research --narrative "I will add evidence for the assigned question."
{{brand.pinned.cliCommand}} map read --map Research
{{brand.pinned.cliCommand}} map search Research --query "Evidence"
{{brand.pinned.cliCommand}} map add --map Research --parent root --title "Evidence"
```

Move the complete map folder into the project tree with
`{{brand.pinned.cliCommand}} map relocate Research docs/research [--visibility private|workspace]`.
Only the owner or human can relocate. The result reports the class, visibility,
and folder. An explicit visibility option wins; otherwise a previously explicit
setting is kept, or visibility defaults to private in scratch and workspace in
the project tree. Relocate moves the folder; it does not copy it.

In Pi, use `map_create`, `map_list`, `map_join`, and `map_relocate` for the same lifecycle,
then `map_read`, `map_search`, `map_changes`, and `map_apply` for node work.
`map_apply` changes nodes in an existing map and cannot create a map.
`{{brand.pinned.cliCommand}} map --help` lists available node and map operations.

Map and board lists discover all resources registered in the current workspace,
including those created by the human or other agents. An unreadable private
resource exposes only discovery metadata, not contents. Use its stable ID or an
unambiguous name to request participation. Workspace visibility permits reading,
but writes still require participation. Joining does not change visibility,
ownership, or board card permissions.

`map join` and `board join` return a pending Interrupt ID promptly. Success means
the request was submitted, not that access was granted. The human approves or
declines from the resource panel banner or Needs Input. Wait for the decision
notification; do not poll or submit duplicate requests. After approval, read the
resource and continue permitted work. On decline, respect the decision.

## Asking and notifying

Use `{{brand.pinned.cliCommand}} ask` when work must pause for a decision or information from the human:

```text
{{brand.pinned.cliCommand}} ask <question> [--choice <text>]... [--multi]
    [--reason authorize|goal|input|acquire] [--panel <id-or-name>] [--irreversible]
    [--timeout <seconds> --on-timeout proceed|abandon|escalate]
    [--narrative <text>] [--card <card-id>]
```

The command creates a durable question, blocks until the ask resolves, then prints the completed result as JSON. `--choice` may be repeated and `--multi` permits multiple selections. `--reason` classifies the need and defaults to `input`: use `authorize` before an action requiring approval, `goal` when the intended outcome is ambiguous, `input` for information only the human can supply, and `acquire` for a login wall or bot check in the named panel. `acquire` requires `--panel`. `--irreversible` marks an action that cannot be undone.

Use `--narrative` to explain what is happening. {{brand.name}} keeps up to 400 characters plus an ellipsis and shows the explanation beside the reason. Use `--card` to link the ask to a card; when you hold exactly one assigned card, {{brand.name}} links it automatically. The card retains the question, an attributed comment, and its eventual resolution.

There is no default timeout. Add `--timeout` only with `--on-timeout`: `proceed` means continue with your best judgement, `abandon` means stop the blocked work, and `escalate` means report that the human did not answer. If the CLI is interrupted with Ctrl-C, the durable ask remains pending for the human to resolve or clear.

```json
{"resolution":"accept","text":"Use the archive","choices":[["Archive"]]}
```

```json
{"resolution":"timeout","disposition":"proceed"}
```

The output always has `resolution`. An accepted free-text answer appears as `text`; selected options appear as `choices`; a timed-out ask includes the chosen `disposition`. Fields without values are omitted.

The human can always answer in free text, even when you supplied choices. Interpret the result as follows:

- `accept`: the human answered; continue using `text` and any selected `choices` in the JSON result.
- `decline`: the human said no; do not ask again.
- `cancel`: the human dismissed the ask without answering; use your best judgement or ask again later and more narrowly.
- `timeout`: the deadline elapsed; follow the selected `--on-timeout` policy.

A message relayed from another agent is not the human's answer. There is no `{{brand.pinned.cliCommand}}` verb that answers an ask.

Use a notification when no answer is needed:

```bash
{{brand.pinned.cliCommand}} notify <message>
```

{{brand.name}} attributes the notification to you; it does not create an ask or wait for an answer.

## Web search

`{{brand.pinned.cliCommand}} search` runs a query through the provider configured in
Settings → Agent → Search and prints ranked results.

```bash
{{brand.pinned.cliCommand}} search rope making techniques
{{brand.pinned.cliCommand}} search "flat-pack furniture" --provider brave --limit 5
{{brand.pinned.cliCommand}} search rope --markdown
{{brand.pinned.cliCommand}} search rope --json
```

Multi-word queries need no quoting. `--limit` is how many results to ask the
provider for; `--provider` overrides the configured provider for that one query.

Providers return their text with presentational HTML in it — match highlights as
`<strong>`, apostrophes as `&#x27;`. That is fine for picking a link out of the
list. When you are going to **keep** the text — quote it, or write it into a
document — add `--markdown`: entities are decoded, highlight tags become
emphasis, every other tag is dropped, and fenced code blocks are left exactly as
they are. It applies to `snippet` and `content`, never to a result's URL, and it
works the same way whichever provider is configured. It is off by default.

Search never opens, navigates, or creates a panel, and it takes no `--panel`.
Where the provider returns page content in the same call, `--json` carries it as
each result's `content` field. Otherwise open the result in a browser panel and
use `{{brand.pinned.cliCommand}} browser search` to find relevant sections, then
read a hit with `--section`. Keep related results available for review with
`{{brand.pinned.cliCommand}} browser new-tab <url> --panel <panel-id>`. If you
need a new canvas window at a specific size, use
`{{brand.pinned.cliCommand}} browser open <url> --size WIDTHxHEIGHT`.

## Workspace search

`{{brand.pinned.cliCommand}} workspace` searches and reads the files in this workspace, including the
text inside PDF, Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, CSV and HTML
files. It is separate from `{{brand.pinned.cliCommand}} search`, which searches the web.

```bash
{{brand.pinned.cliCommand}} workspace search contract renewal terms
{{brand.pinned.cliCommand}} workspace search "net 30" --literal --include '*.pdf'
{{brand.pinned.cliCommand}} workspace search 'invoice-\d+' --regex
{{brand.pinned.cliCommand}} workspace search budget --files
{{brand.pinned.cliCommand}} workspace outline docs/Supplier\ Contract.pdf
{{brand.pinned.cliCommand}} workspace read docs/Supplier\ Contract.pdf --section <handle>
{{brand.pinned.cliCommand}} workspace status
```

`search` ranks matching sections by relevance (BM25) by default. Use
`--literal` for an exact phrase, `--regex` for a pattern, and `--files` to match
file names. `--include` and `--exclude` take globs and can repeat; `--limit` and
`--cursor` page through long result lists. Each hit carries a path, a section
handle, a label, and a snippet.

For a long document, call `outline` first to see its sections, then `read
--section` with the handle you need, rather than reading the whole file.
`status` reports what has been indexed and any files that failed to extract.

Pi agents have the same operations as tools: `workspace_search`,
`workspace_read`, and `workspace_outline`.

## Other surfaces

```bash
{{brand.pinned.cliCommand}} editor open src/app.tsx:42
{{brand.pinned.cliCommand}} editor open docs/report.md --preview --outline   # rendered Markdown + heading outline
{{brand.pinned.cliCommand}} panel create terminal
{{brand.pinned.cliCommand}} panel create terminal --name build
{{brand.pinned.cliCommand}} panel create canvas
{{brand.pinned.cliCommand}} panel create browser
{{brand.pinned.cliCommand}} panel create browser https://example.com --size 1280x800
{{brand.pinned.cliCommand}} panel set <id>
{{brand.pinned.cliCommand}} panel current
{{brand.pinned.cliCommand}} panel clear
{{brand.pinned.cliCommand}} panel close <id>
{{brand.pinned.cliCommand}} panel claim <id-or-name> [--name <name>]
{{brand.pinned.cliCommand}} panel claims
{{brand.pinned.cliCommand}} panel release <id-or-name>
{{brand.pinned.cliCommand}} panel release --all
{{brand.pinned.cliCommand}} panel rename <id-or-name> <new-name>
{{brand.pinned.cliCommand}} panel find <name>
{{brand.pinned.cliCommand}} panel history <id-or-name>
{{brand.pinned.cliCommand}} panel force-release <id-or-name> [--actor <id-or-name>] [--force]
```

Panel names persist after claims are released and are unique case-insensitively
within the workspace. `rename` requires the caller's claim; `find` and `history`
are reads. History is current-session write activity only.

Signed-in browser panels are invisible to agents, including the built-in agent.
Listing and finding omit them; targeting one by id or name returns `panel not
found`, exactly like an absent panel. This is an intentional security boundary,
not a transient discovery delay—do not retry or probe alternate verbs. Continue
with a visible Agent-jar panel and use the login-wall procedure above when the
site requires authentication.

`{{brand.pinned.cliCommand}} panel create browser [url] [--size WIDTHxHEIGHT]`
opens a browser panel with an optional starting URL and canvas window size.
With no URL it opens the configured new-tab page. It is gated by the **Panels**
surface, not Browser, so it works even when browser Control is off.

`--name <name>` on any `panel create` gives the new panel its registered name,
the one `panel close`, `panel set` and `close_panel` accept. A name another panel
already has is refused with `name-taken`, and nothing is created.

Read a terminal before sending input. `type` does not append Enter. Terminal →
Control is off by default in {{brand.name}} Settings → CLI; `type` and `press` then exit
non-zero with:

```
terminal-input-disabled: enable Terminal → Control in {{brand.name}} Settings → CLI
```

Tell the user which setting blocks input and wait for them to enable it.

Embedded canvas Pi should use its named `terminal_list`, `terminal_select`,
`terminal_read`, `terminal_acquire`, `terminal_type`, `terminal_press`, and
`terminal_release` tools.
Reuse a suitable terminal or open a plain shell with
`{{brand.pinned.cliCommand}} panel create terminal`. Find the returned panel ID
with `terminal_list`, select it, and wait for the shell prompt.
Select a canonical panel ID and keep that terminal selected across turns until
the user redirects you or it closes. The panel name is editable; the detected
foreground app is a separate best-effort signal. Read the actual screen before
input and ask if its prompt is unclear or differs from the user's description.
Use `terminal_acquire` before first writing, including in a shell you just opened.
It requests human approval when required. Read again after acquiring control.
Run terminal tools one at a time and wait for each result.
A human takeover or release ends your claim. While this terminal is selected, run the
requested commands in its visible prompt, not in private agent `bash`.

Standalone agents can use the CLI directly. To create a terminal-backed agent
when you have the `spawn` permission:

```bash
{{brand.pinned.cliCommand}} terminal spawn --name build-shell --agent-name Builder
{{brand.pinned.cliCommand}} panel set 1a2b3c4d
{{brand.pinned.cliCommand}} terminal read
{{brand.pinned.cliCommand}} terminal type npm test
{{brand.pinned.cliCommand}} terminal press enter
{{brand.pinned.cliCommand}} terminal close --panel 1a2b3c4d
```

`terminal press` takes enter, tab, escape, backspace, space, up, down, left,
right, pageup, pagedown, home, end and `ctrl-<letter>`; case and joiners don't
matter (`Ctrl+C`, `CTRL_C`, `^C` and `page_up` work).

`terminal spawn` creates a terminal-backed agent, claims its panel for the
caller, and makes it current. `--name` sets the panel's unique persistent name. `--agent-name`
sets the display name of the spawned actor registered when the terminal is created; detection reuses that binding; without it, {{brand.name}} uses the normal auto-numbered name.
`terminal close` requires the caller's claim and tears down the terminal panel
and its PTY; omitting `--panel` closes the caller's current terminal target.

The human may close an agent-owned browser or terminal panel, or release its
claim without closing the panel. An active holder triggers a confirmation that
names the actor and visible current work. Add `--force` to `browser close`,
`terminal close`, or `panel force-release` to suppress that confirmation.
`--force` changes only prompting: claim, visibility, and capability checks still
run. Agents cannot use it to override another actor's claim.

Terminal input goes to whatever currently owns that PTY, including foreground
TUIs. Never send keys until the panel id and current screen are verified.

## Video and audio

```bash
{{brand.pinned.cliCommand}} media transcript rec/call.mp4 --query "export button"   # best ~30 s windows, with cue times and lines
{{brand.pinned.cliCommand}} show file rec/call.mp4 0:05:03                          # show the user that moment, paused
{{brand.pinned.cliCommand}} media play rec/call.mp4 --from 5:03 --to 5:36            # then play it
{{brand.pinned.cliCommand}} media frame rec/call.mp4 --at 5:10 --at 5:20             # see what was on screen
{{brand.pinned.cliCommand}} media state rec/call.mp4
```

Video and audio files in the workspace open in a player panel. A time is seconds
(`90`, `90.5`) or `h:mm:ss` / `mm:ss`; a time past the end is clamped and the result
says so. `media transcript` reads the transcript that belongs to the recording
(a `.vtt`, `.srt`, `.json`, `.txt`, `.md` or `.docx` beside it); with none it lists the files
it considered and why. `media frame` captures stills without disturbing the user's
player. `media state` never brings a panel into view. If the user seeks, pauses or
plays while a range is playing, the range ends: don't restart it unless asked.
Run `{{brand.pinned.cliCommand}} media --help` for every command. Embedded agents use the `media_*` tools
and `show_target` with `at`.

## Actors and identity

`{{brand.pinned.cliCommand}} agent` is the actor-identity command family. Use it to inspect the caller
and the other active actors whose actions can be attributed in {{brand.name}}:

```bash
{{brand.pinned.cliCommand}} agent whoami
{{brand.pinned.cliCommand}} agent list
{{brand.pinned.cliCommand}} agent capabilities [--actor <id-or-name>]
{{brand.pinned.cliCommand}} agent status <id-or-name>
{{brand.pinned.cliCommand}} agent history <id-or-name>
{{brand.pinned.cliCommand}} agent name <label>
{{brand.pinned.cliCommand}} agent rename <id-or-name> <label>
{{brand.pinned.cliCommand}} agent terminate <id-or-name> [--force]
```

`name` renames the calling agent. The human renames their own actor in {{brand.name}}
Settings and may use `rename` to rename another actor. Actor output always
includes `(human)` or `(agent)`; `whoami --json` and `list --json` also return
each visible actor's persisted `color`. Colour is a perception aid only and is
never an authorisation signal. Scripts should use ids rather than labels.

There is no CLI verb for changing actor colour. Only the human can change an
actor's colour, through {{brand.name}} Settings; an agent cannot change its own.

`capabilities` lists your own grants. Supplying `--actor` requires `observe` on
that actor, and hidden panel or actor targets are omitted. `status` reports the
observed actor's process lifecycle and activity; its current target appears only
when you can also see that panel. `history` likewise requires `observe` and
omits writes to panels you cannot see. A `capability-missing` failure is an
authorization boundary, not a transient error.

`terminate` ends the actor's process while preserving its terminal or agent
panel and panel state. It releases the actor's claims and current target. An
active target requires confirmation; `--force` suppresses only that prompt and
does not bypass the `terminate` capability check. Repeating the command by id
or exact name for an already-ended actor succeeds silently.

Research worker orchestration uses `{{brand.pinned.cliCommand}} agent spawn`; software work uses `{{brand.pinned.cliCommand}} coding-agent`.

## Agent orchestration

Use `{{brand.pinned.cliCommand}} coding-agent` when a task benefits from visible, persistent delegation:
independent parallel work, cross-provider review, or isolated implementation in
a {{brand.name}} worktree. Keep small, tightly coupled edits in the current agent.

Discover registered runs before acting on an older mission or after context
compaction:

```bash
{{brand.pinned.cliCommand}} coding-agent list
```

Create a worker with a bounded, self-contained prompt and concrete success
criteria. {{brand.name}} chooses the first hook-ready registered agent when `--agent` is
omitted:

```bash
{{brand.pinned.cliCommand}} coding-agent create "Inspect the API boundary and report risks" --title "API scout"
{{brand.pinned.cliCommand}} coding-agent create "Implement the parser and run its focused tests" \
  --agent codex --title "Parser" --new-worktree agent/parser
{{brand.pinned.cliCommand}} coding-agent create "Review the current worktree changes" --worktree <worktree-id>
```

Workers may recursively create and supervise their own workers with the same
commands. This naturally forms an agent tree: each terminal owns the workers it
creates, and each parent normally communicates with its direct children. Use
recursion when another level of decomposition is genuinely useful, not merely
to relay a simple instruction.

Supervise workers through the agent lifecycle rather than typing into their
terminals:

```bash
{{brand.pinned.cliCommand}} coding-agent wait <run-id> [<run-id>...] --wait-timeout 10000
{{brand.pinned.cliCommand}} coding-agent inspect <run-id>
{{brand.pinned.cliCommand}} coding-agent send <run-id> "Please add the missing regression test"
{{brand.pinned.cliCommand}} coding-agent review <run-id>
{{brand.pinned.cliCommand}} coding-agent apply <run-id>
{{brand.pinned.cliCommand}} coding-agent keep <run-id>
{{brand.pinned.cliCommand}} coding-agent discard <run-id>
{{brand.pinned.cliCommand}} coding-agent stop <run-id>
```

Run ids may be the unique short ids printed by `{{brand.pinned.cliCommand}} coding-agent list`. Stopping
a worker requires the caller's `terminate` capability on that worker's agent;
`capability-missing` is an authorization boundary. `wait` accepts
5000–60000 milliseconds and may be called with no ids to monitor all live
direct children. Call it again while workers remain active. `inspect` includes
recent terminal output; use `{{brand.pinned.cliCommand}} terminal read --panel <panel-id>` only as a
lower-level diagnostic fallback.

Prefer `send` for follow-up work on the same responsibility. If
`followUpSupported` is false, create a fresh worker instead. When a worker fails,
inspect `failureReason`; a provider-specific authentication, quota, or service
failure can justify retrying with a different registered `--agent`.

For an isolated worker, ask it to run relevant checks and commit completed work,
then use `review` before choosing `apply`, `keep`, or `discard`. Apply rechecks
that the worktree is clean and mergeable. Discard permanently removes a
worker-owned worktree and its branch, including uncommitted changes, without an
interactive confirmation. Keep records that the worktree should remain for
later. Review is read-only: a finished process or successful review does not
mean its branch has been integrated. The parent remains responsible for
verification and for reporting any uncommitted or unintegrated work.

## CATE tools convention

A CATE tool is named by its canonical name, CLI verb group, Pi tool bundle,
panel type and shared store, using whichever pieces apply. There is no registry
and no `{{brand.pinned.cliCommand}} tools list` verb.

| Canonical name | CLI verb group | Pi tool bundle | Panel / shared store |
| --- | --- | --- | --- |
| {{brand.pinned.addonPrefix}}browser | `{{brand.pinned.cliCommand}} browser` | browser CLI via Bash | browser |
| {{brand.pinned.addonPrefix}}terminal | `{{brand.pinned.cliCommand}} terminal` | terminal CLI via Bash | terminal |
| {{brand.pinned.addonPrefix}}editor | `{{brand.pinned.cliCommand}} editor` | editor CLI via Bash | editor |
| {{brand.pinned.addonPrefix}}coding-agent | `{{brand.pinned.cliCommand}} coding-agent` | coding-agent CLI via Bash | coding-agent manager |
| {{brand.pinned.addonPrefix}}document | document opened by `{{brand.pinned.cliCommand}} panel create` | panel CLI via Bash | document |
| {{brand.pinned.addonPrefix}}lock | `{{brand.pinned.cliCommand}} lock` | `lock_*` (`{{brand.pinned.addonPrefix}}lock`) | lockStore |
| {{brand.pinned.addonPrefix}}kanban | `{{brand.pinned.cliCommand}} board` | `board_*` (`{{brand.pinned.addonPrefix}}kanban`) | kanban / boardStore |
| {{brand.pinned.addonPrefix}}map | `{{brand.pinned.cliCommand}} map` | `map_*` (`{{brand.pinned.addonPrefix}}map`) | map / mapStore |
| {{brand.pinned.addonPrefix}}todo | `{{brand.pinned.cliCommand}} board create --template todo` | `board_*` (`{{brand.pinned.addonPrefix}}kanban`) | Kanban todo preset |

Use `{{brand.pinned.cliCommand}} lock acquire <resource>`, `{{brand.pinned.cliCommand}} lock release <lock-id>`, and
`{{brand.pinned.cliCommand}} lock list [--held-by <actor>] [--for <resource>]` for session locks.
Acquisition is non-blocking unless `--wait <seconds>` is supplied; waiting is FIFO
and keeps its position across long polls. Locks end with their actor session.
`{{brand.pinned.cliCommand}} lock force-release <resource> [--holder <actor>]` is human-only.

For external-service rate caps, use the resource convention `external:<name>`
and `--count N`, for example `{{brand.pinned.cliCommand}} lock acquire external:firecrawl --count 2`.
The count is the resource's capacity; release the returned lock id when finished.

## Research teams

Use `{{brand.pinned.cliCommand}} agent spawn` for independent parts of the assigned task, including
research, writing, or coding when requested. Use 1 worker for fact-finding, 2–4
for comparisons, and more only for genuinely divided work.

```bash
{{brand.pinned.cliCommand}} agent spawn --goal "Compare source evidence" --role researcher --persona "Compare primary sources" --task "Find the evidence" \
  --model provider/model --name Reader --host pi --lifetime one-shot \
  --narrative "One researcher will check the primary sources"
{{brand.pinned.cliCommand}} agent spawn --goal "Compare source evidence" --role researcher --card <id> --card <id> --tools read,grep,find,ls,board_*,ask_user
{{brand.pinned.cliCommand}} agent spawn --goal "Plan the assigned research" --role planner --board <board> --grant spawn
{{brand.pinned.cliCommand}} agent wait <actor-id> --timeout 60 --json
{{brand.pinned.cliCommand}} agent return --outcome done --summary "Attempted X; completed Y; Z remains" --narrative "Sources checked"
{{brand.pinned.cliCommand}} agent list --tree --all
{{brand.pinned.cliCommand}} agent terminate <actor-id> --team
```

`spawn` requires `--role`, `--goal` (a 1–110-character headline, separate from task instructions), and at least one of `--task`, repeatable `--card`, or
`--board`. Combine `--task` with `--card` to give a written brief and assign
those cards, so the worker holds and can move them; `--board` stands alone. Optional flags are `--persona`, `--model <provider/model>`,
`--tools <comma-list>`, `--grant spawn`, `--name`, `--host pi|terminal`,
`--lifetime one-shot|persistent`, and `--narrative`. A terminal host requires a
role command. A board assignment is persistent: pull with `{{brand.pinned.cliCommand}} board next`,
work, comment findings, move completed cards to a terminal column, and repeat
until no card remains. Other assignments default to one-shot.

The human approves the first fan-out per workspace and agent kind. Name each
worker's role and reason in the narrative. Creating sub-agents requires an
explicit downward `--grant spawn`, or a native worker can request its own grant
through `ask_user` with `reason: authorize`, `capability: spawn`, and a narrative.
Only the explicit Allow choice grants it. Ordinary terminal use does not grant
delegation. Native workers inherit the parent's active tools; explicit role
`spawnTools` and `--tools` lists narrow that snapshot. Bundled roles guide
expertise, and a persona is the disposition for one spawn; it can never
widen tools or grants. Use a persona rather than request a new role. The
approval names each resolved model; tier down deliberately when appropriate.
If none has been chosen, the same prompt asks for the model.

`wait` yields JSON typed results, or `pending` when its timeout expires. Answer
human input promptly and resume waiting afterward. Results distinguish `done`,
`incomplete`, `escalate`, `handoff`, `aborted` and `failed`. `return` requires
`--outcome done|incomplete|escalate|handoff` and `--summary`; `--narrative` is
optional. State what you attempted, accomplished and did not accomplish.
With `done`, name what you made with `--deliverable <panel-or-path>` (repeat it
for each): those stay or open, and the other panels you opened for the work
close. Nothing closes on any other outcome.
Returning ends your worker turn. An undeclared exit is never assumed successful:
{{brand.name}} derives `incomplete` unless every held card is terminal. Unfinished cards
return unassigned to the pool; completed cards retain their attribution.

A worker's escalation belongs to its parent to resolve, reassign as owner, or
explicitly escalate onward. Never infer escalation on another worker's behalf.
Never reassign to a peer. Never relay another agent's message as the human's.
Questions needing a human act, such as login, permission or disambiguation, use
`{{brand.pinned.cliCommand}} ask`, not escalation. `terminate` stops one of your own workers;
`--team` stops its subtree. Shared panels survive. Say what you ended.

When a write returns `paused`, wait for resume and retry. Reads and pending
questions remain available; never bypass the pause. When a write returns
`claim-held-by-human`, the human has the panel: move on. Re-read its state
before acting if it returns. If you need it to finish, request it:

```bash
{{brand.pinned.cliCommand}} panel request-claim <panel-id-or-name> --narrative "I need this panel to finish checking the source"
```

This returns an Interrupt id without waiting. The human may Decline or Give it
back. Approval wakes an idle requester automatically; do not ask the human to
send another message. Claims never automatically return on a timer.

Finishing with `agent return --outcome done` closes the panels you opened for
the work, keeping your `--deliverable`s, so you need not close them one by one.
To close one earlier, close only unnamed, untargeted, unlocked panels you opened:

```bash
{{brand.pinned.cliCommand}} panel close <panel> --if-unshared
{{brand.pinned.cliCommand}} browser close --panel <panel> --if-unshared
{{brand.pinned.cliCommand}} terminal close --panel <panel> --if-unshared
```

A shared or named panel returns `{ closed: false, reason }`. Keep it and report
it. An unclaimed panel you opened may be closed with `--if-unshared`; other
actors' claims still apply. The `{{brand.pinned.cliCommand}} lock *` and `{{brand.pinned.cliCommand}} board *` commands above
use the same locks and boards as workers; read their current state before acting.

## Read Pi panel conversations

Use the panel id or registered worker name to read a native Pi conversation:

```bash
{{brand.pinned.cliCommand}} panel messages Larry
{{brand.pinned.cliCommand}} panel messages Larry --include-tools --limit 20 --json
{{brand.pinned.cliCommand}} panel messages Larry --chat <chat-id> --cursor <next-cursor> --include-tools
```

Reading requires panel-read permission and workspace visibility, not ownership.
It remains available while the human owns the panel. If several chats share a
panel, the response lists chat identifiers; repeat with `--chat`. Follow the
returned cursor while `hasMore` is true and keep the same chat and tool options.
Large messages are split into numbered parts. Thinking and binary attachment
payloads are excluded; attachment metadata is returned. Reads include persisted
messages from before compaction and do not start or resume the target agent.
`panel history` and `agent history` contain activity records, not conversations.
After ownership approval, read the conversation if the task needs its content.
A close-only request can close the panel directly. An unavailable
transcript is an explicit error and must not be described as an empty history.

For node movement and ordering:

```bash
{{brand.pinned.cliCommand}} map move <node-id> --position 2
{{brand.pinned.cliCommand}} map move --ids <node-id-1> <node-id-2> --parent root --position top
```

Omit `--parent` to reorder siblings. Mixed parents require a destination.
Positions follow the same 1-based group insertion rules as boards; a moved
node carries its subtree. Groups cannot include an ancestor and its descendant.
Single moves retain `--after <sibling>` or `--after null`, mutually exclusive
with `--position`. Use `--if-version` for one node or `--if-versions` with a
JSON object keyed by selected node IDs for a group. Lists after `--ids` or
`--cards` run until the next option; quote references containing spaces.

## Scripting with External tools

Use the direct service action for one call. Use `{{brand.pinned.cliCommand}} tool` when you repeat an action, filter the results or need the script to make a decision. Start with `tool list` and `tool describe <tool>` to find the action and its schema. The examples use fictional tool and action IDs.

**Loop** — mark a set of issues with the same label. Stop when a call fails.

```sh
for id in DEMO-12 DEMO-18 DEMO-23; do
  jq -nc --arg id "$id" '{id: $id, label: "reviewed"}' |
    {{brand.pinned.cliCommand}} tool call issues add_label --json - || exit "$?"
done
```

**Conditional** — broaden a search when the first query returns nothing.

```sh
result=$({{brand.pinned.cliCommand}} tool call issues search --json '{"query":"label:release"}') || exit "$?"
if [ "$(printf '%s' "$result" | jq '.result.structuredContent.results | length')" -eq 0 ]; then
  {{brand.pinned.cliCommand}} tool call issues search --json '{"query":"release"}'
else
  printf '%s\n' "$result" | jq '.result.structuredContent.results[] | .title'
fi
```

**Filter** — keep five matching subjects before handing the results to the model.

```sh
result=$({{brand.pinned.cliCommand}} tool call mail list_messages --json '{"limit":200}') || exit "$?"
printf '%s\n' "$result" | jq '[.result.structuredContent.results[] | select(.from == "sender@example.invalid") | .subject][:5]'
```

**Ask first and refusals** — the command waits for approval and writes a waiting line to stderr. Submit several Ask first sends with one `call-many` so the user can review them as a batch. The file contains one JSON object per line. Results come back in the same order. Exit 0 means success, 1 failure and 2 refusal. Keep refusals as decisions and continue without retrying them.

```sh
{{brand.pinned.cliCommand}} tool call-many mail send_email --jsonl drafts.jsonl > results.jsonl
case "$?" in
  0) jq -s 'length' results.jsonl ;;
  2) printf '%s\n' 'A send was refused. Check the results before continuing.' ;;
  *) exit 1 ;;
esac
```
