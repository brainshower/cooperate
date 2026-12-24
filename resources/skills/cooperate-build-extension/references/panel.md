# The panel

An extension has one panel. It shows whichever item it was opened for, so it draws the right view
for that item's kind. Working code for everything here is in `reference/`.

## The files

`index.html` is plain HTML with a root element and one module script. {{brand.name}} adds Tailwind
and the theme itself: add no stylesheet links, no CDN scripts, no fonts.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Reading Shelf</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.jsx"></script>
  </body>
</html>
```

Source files are `.jsx`, `.tsx`, `.ts`, `.js` and `.css`. They import each other by relative path
with the extension written out (`./ReadingList.jsx`), and the UI kit by bare name. There is no
build step: write the files and install.

## The UI kit

The same libraries an artifact has, under the same names, and nothing else:

- `react`, and `react-dom/client` for `createRoot`
- `@/components/ui/<name>`: the shadcn components an artifact has (the `{{brand.pinned.skillPrefix}}design` skill's
  `references/components.md` lists every one)
- `@/lib/utils` for `cn`
- `lucide-react` for icons inside the panel
- `recharts` for charts
- `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/modifiers` and `@dnd-kit/utilities` for things
  the user drags (see "Dragging things")
- `@/components/markdown` (`Markdown`) and `@/components/mermaid` (`Mermaid`)
- Tailwind classes

Anything else (another package, a CDN URL, `fetch`) is not available. An unknown import shows as
an error in `extension_logs`. Because the imports are the same, component code from the sketch
moves into the panel nearly unchanged; only where the data comes from changes.

How the panel should work and look (the theme's classes, the controls, the states, "Refresh") is
in the `{{brand.pinned.skillPrefix}}design` skill and its `references/extensions.md`.

## What the frame draws

Around the panel, {{brand.name}} draws the header with the extension's icon and the item's name,
and the ⋯ menu (Reload, Rename…, Keep in workspace…, Archive, Delete…, by what the item's kind
allows). It also draws the states where the panel can't run or the item can't be changed: didn't
load, removed, archived, read-only.

The extension draws only its content (`{{brand.pinned.skillPrefix}}design`'s `references/extensions.md` says what that leaves
to draw).

## `window.{{brand.pinned.extensionGlobal}}`

The panel talks to {{brand.name}} through `window.{{brand.pinned.extensionGlobal}}`. It acts as the user.

**Calling declared actions for a source-backed item**

Use `window.{{brand.pinned.extensionGlobal}}.actions.call(action, input)` for each action in the manifest, including reads. The open panel supplies its item. The name is the exact manifest key, and the input object uses the action's declared input names. A successful call returns the action's own value in `reply.result`. A refusal returns `ok: false`, `code` and a user-facing `message`.

```js
const host = window.{{brand.pinned.extensionGlobal}}
const list = await host.actions.call('list-contacts', {})
if (list.ok) showContacts(list.result)
else showProblem(list.message)

const saved = await host.actions.call('add-contact', { name, email })
if (!saved.ok) showProblem(saved.message)
```

Use `host.actions.refresh()` for the panel's Refresh button. On success, `reply.result[sourceId].rows` contains rows with `id` and `fields`, alongside `problems` for that source. Subscribe with `host.data.onChange(change => …)` so Refresh from another caller updates the same view. When `change.sources` is present, draw those rows directly. When a declared write changes the item, call the list action again. The panel is not reloaded, so it keeps the user's place (`references/extensions.md` in `{{brand.pinned.skillPrefix}}design`). Unsubscribe when the panel unmounts.

**Which item.**

```js
const context = await {{brand.pinned.extensionGlobal}}.panel.context()
// { item: { id, name, kind } | null, record: string | null, readOnly: null | 'archived' | 'upgrade-failed' | 'newer-version' }
```

- `item.kind` picks the view. `item` is null when the panel has nothing open: show an empty state.
- `record` is the record to land on, when the panel was opened at one.
- `readOnly` is null, or why the item can't be changed. When it is set, offer no editing controls.
- `{{brand.pinned.extensionGlobal}}.panel.onContextChange(cb)` fires when any of it changes (a rename, an archive); read the
  context again. `{{brand.pinned.extensionGlobal}}.panel.onOpenRecord(cb)` is called with a record id when the agent, a search
  result or another panel asks an open panel to land on a record: select it, scroll to it, mark
  it.
- Implement `{{brand.pinned.extensionGlobal}}.panel.onRevealRecord(async id => ...)` for explicit “show me” requests. Center
  the record in the panel and give it a temporary visible highlight without changing saved data;
  return `true` only after doing so, or `false` if it cannot be shown. To let the host center and
  zoom the canvas on the record too, return `{ shown: true, bounds: { x, y, width, height,
  viewportWidth: innerWidth, viewportHeight: innerHeight } }` using the visible record's
  `getBoundingClientRect()` in guest viewport pixels after scrolling. Existing boolean callbacks
  remain supported. Never change saved data just to highlight a record. Register once the data and
  view are ready, and unsubscribe on unmount. The host waits briefly for the result and reports
  an unconfirmed reveal honestly.
- Every `on…` returns a function that stops listening. Call it when the component unmounts.

**Ready.** Call `{{brand.pinned.extensionGlobal}}.panel.ready()` once, when the first render with real content is on screen.
If it isn't called within 15 seconds the frame shows that the panel didn't load. Screenshots wait
for it too, so call it after the first data has loaded.

**Fit to Contents.** Mark the primary scroll area with `data-fit-content` when it should expand with the window. A panel without a measurable scroll area can supply its size via
`{{brand.pinned.extensionGlobal}}.panel.setContentSize?.({ width, height })`. Report the viewport
the content needs in guest CSS pixels, including any toolbar or padding drawn by the extension.
Use the content's natural bounds, independent of the current viewport, and update the report when
those bounds change. Pass `null` to clear the report. The Fit to Contents button uses live scroll
overflow when available. The window can grow past the visible canvas edges or shrink
until its main content just fits.
The optional call keeps the extension compatible with earlier versions of {{brand.name}}.

**Data.** `{{brand.pinned.extensionGlobal}}.data.<command>(args)` for every data command, with the same arguments and results
as the `data_*` tools (data.md). Items are kept through `{{brand.pinned.extensionGlobal}}.data` only.

```js
const { records } = await {{brand.pinned.extensionGlobal}}.data.records({ item: item.id, kind: "book" })
const added = await {{brand.pinned.extensionGlobal}}.data.add({ item: item.id, kind: "book", set: { title, status: "to-read" } })
await {{brand.pinned.extensionGlobal}}.data.edit({ item: item.id, record: id, set: { status: "finished" }, unset: ["section"] })
```

A refusal is **not thrown**. The promise resolves to `{ ok: false, code, message, … }`: check for
it after every call and show `message` to the user (`reference/data.js` wraps this once).

**Live changes.** `{{brand.pinned.extensionGlobal}}.data.onChange(cb)` calls `cb({ item, changes, by })` for every change to
the panel's open item: from the panel itself, the agent, another extension or a hand edit of the
files. `changes` is a list of `{ action, record?, kind?, fields? }`; `by` says who:
`{ kind: "user" }`, `{ kind: "user", through: "<extension id>" }`, `{ kind: "agent", id, name }`,
`{ kind: "cate", … }` or `{ kind: "file" }`.

- Update from `onChange`, not from your own save: one path, so the panel always shows what is
  stored.
- `by` tells you what the agent changed, so the panel can mark it.
- Keep the editor and its caret mounted when applying live changes. If a change would remove or
  replace the editor the user is working in, keep that editor and offer the latest change with
  `host.panel.deferUpdate?.(() => applyChange())`. {{brand.name}} shows **View update** in the panel's
  bottom bar. The method returns a function that withdraws the offer when it no longer applies.
- If edits are saved on a delay, use `host.panel.onBeforeUpdate?.(flush)` to finish saving when
  the user accepts a deferred reload or reveal. Return a promise that resolves after saving
  or rejects so the user can retry the update.
- Changes to **other** items don't arrive here. A view that shows other items' data reads again
  when the user asks (a refresh control).

**Attachments.** `{{brand.pinned.extensionGlobal}}.data.attachmentUrl({ item, record, name })` resolves to a URL the panel can
put in an `<img>` or a link.

**Opening another item.** `{{brand.pinned.extensionGlobal}}.extension.open({ item, record? })` opens that item beside this
panel, at the record when given. Use it for a link into another item.

**Links the user writes.** When the user's text can hold links (a note, a description), write them as
Markdown links `[label](target)` and also link bare `https://…` addresses, then open a clicked one with
`{{brand.pinned.extensionGlobal}}.links.open(href)`. It needs no access, and works only during the user's
click or key press (otherwise `{ ok: false, code: "no-user-action" }`). Never use an `<a href>`: the panel
cannot navigate. What a target opens:

- `https://…`: a new browser panel.
- A path: the file or folder, the way the Markdown preview opens it. `docs/a.md` and `/docs/a.md` are
  from the workspace root; a full path or `~/…` works too, even outside the workspace (the user's
  click opens that one file). `#L12` or `#heading` lands inside it.
- `{{brand.pinned.cliCommand}}:item/<item>/<record>`, `{{brand.pinned.cliCommand}}:board/<board>/<card>`, `{{brand.pinned.cliCommand}}:map/<map>/<node>`
  (the last part optional) and `{{brand.pinned.cliCommand}}:artifact/<id>`: shows that thing.

A refusal is `{ ok: false, code, message? }`; say `not-found` plainly next to the link ("No file at
docs/a.md"). The other codes: `bad-link` (not a link it can open), `no-user-action` (not during a click),
`no-workspace` (the workspace has no folder for a path) and `not-opened` (anything else; show its
`message`).

**Browser checks.** If you open a separate canvas browser while checking the
extension, choose its initial size with `browser_open`'s `size: { width, height }`
or `{{brand.pinned.cliCommand}} browser new-panel <url> --size WIDTHxHEIGHT`.
Keep related references in that window with
`{{brand.pinned.cliCommand}} browser new-tab <url> --panel <panel-id>`. Use
separate windows for a side-by-side comparison.

**Theme.** The theme classes follow the theme by themselves. `{{brand.pinned.extensionGlobal}}.theme.onChange(cb)` is there
for the rare thing that can't use a class (a canvas drawing).

**Panel state.** `{{brand.pinned.extensionGlobal}}.storage.panel.get(key)` and `{{brand.pinned.extensionGlobal}}.storage.panel.set(key, value)` keep small
things about this panel only: the selected tab, a filter, a scroll position. **Never items or
records**: those go through `{{brand.pinned.extensionGlobal}}.data`.

## Context capture inside a panel

Put `data-context-id` and `data-context-label` on the element that contains a record, including its editor or detail view. Use the record's stable ID and the name the user sees. Nest marked elements when one record contains another. If a single record can stay selected after focus moves, set `data-context-selected="true"` on its marked element until the selection clears.

{{brand.name}} reads these attributes and any explicitly highlighted text when the user captures context or enters Voice. Use a short label and keep record bodies out of the label.

## A panel, start to finish

1. Read `{{brand.pinned.extensionGlobal}}.panel.context()`; listen to `onContextChange` and `onOpenRecord`.
2. Pick the view for `item.kind`.
3. Load with `{{brand.pinned.extensionGlobal}}.data.records` (fields only; lists come in pages of up to 200, with
   `nextCursor`), and `{{brand.pinned.extensionGlobal}}.data.read` for one record's full text and attachments.
4. Show loading while it loads, an error with a retry when it fails, an empty state when there is
   nothing yet.
5. Call `{{brand.pinned.extensionGlobal}}.panel.ready()`.
6. Save with `{{brand.pinned.extensionGlobal}}.data.add`, `edit`, `remove` or `apply`; show a refusal's message.
7. Reload on `{{brand.pinned.extensionGlobal}}.data.onChange`.
8. Offer no editing when `readOnly` is set.

## Dragging things

When the user moves things themselves (anywhere on an area, between groups, up and down a list),
build it with dnd-kit. The `{{brand.pinned.skillPrefix}}artifact` skill's "Dragging things" section says which hook fits
which layout (`useDraggable`, `useDroppable`, `useSortable` with `SortableContext`), the sensors
to set, how the area scrolls, and how to show a thing held over another group (a `DragOverlay`,
and the panel's own state). The same code runs in a panel. What changes is where a thing's place
is kept.

**How to store where a thing is.**

- **Each draggable thing is a record**, under its own id. Never keep the things as one list in a
  single record: moving one would rewrite them all.
- **A thing's place is stored as fields of the record**, chosen to fit the layout:

  | Layout | Place fields |
  |---|---|
  | Free-form area | a position: `x`, `y` |
  | Discrete groups | which group and the order in it: `group`, `order` |
  | One ordered list | `order` |
  | Grid of cells | `row`, `column` |
  | Nesting | `parent`, `order` |

  These field names are examples. Name the fields to suit what you build.
- **Groups the user can add, rename or reorder are things too**: a kind of record of their own,
  each with its own id and its own `order`.
- **`order` is a number.** A move gives the record the number halfway between its new neighbours;
  one less than the first when it goes to the top, one more than the last when it goes to the
  end. The other records keep their numbers. Renumber the siblings 1, 2, 3 … (one `{{brand.pinned.extensionGlobal}}.data.apply`)
  only when two neighbours are closer than 0.000001.
- **The display is derived**: filter on the group and sort on `order`.

**How to declare the fields.** Positions and orders are `number` fields. A group or a parent is a
`choice` when the set is fixed, and a `link` to the group's record when the groups are records:

```json
"order": { "meaning": "Where it sits in its group, lowest first", "type": "number", "required": true },
"group": { "meaning": "The group it is in", "type": "link", "to": { "kind": "group", "scope": "same-item" } }
```

**Saving a drop.**

- **Save once, on drop**: one `{{brand.pinned.extensionGlobal}}.data.edit` of the moved record, setting only its place fields.
  Never save while the thing is being dragged.
- **Show the result from `{{brand.pinned.extensionGlobal}}.data.onChange`**, as for every other save. The same path shows a
  move the agent made, so the thing slides to its new place in an open panel. Between the drop
  and that change, keep showing the thing where it was dropped from the panel's own state, so it
  does not jump back for a moment.
- **Put the thing back when the save is refused.** A refusal is not thrown: the call resolves to
  `{ ok: false, code, message }`. Draw from what is stored again, so the thing is back in its old
  place, and show `message`.

Write the move and reorder logic as plain functions and test them first (into an empty group, to
the top, onto itself, renumbering). A screenshot cannot drag: see "Check before the user sees it"
in the entry file.

## Rows with problems

When the source check flags a row, show its problem and offer **Ask the agent to fix**
(`{{brand.pinned.skillPrefix}}design`'s `references/extensions.md`, "Data source states", says how). In the button's click handler call `host.actions.askToFix(sourceId, row.id ?? row.row, row.problem)`. The host rechecks the selected problem and sends the row, error and installed contract to the build chat. Keep reads available while the user reviews a proposed version.
