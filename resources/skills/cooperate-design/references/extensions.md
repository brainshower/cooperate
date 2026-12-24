# Extension panels

What applies only to an extension's panel. Read it after `SKILL.md`, before the first sketch, and
again at the `extension_screenshot` check. How the panel talks to {{brand.name}} (the calls, the
events) is in the `{{brand.pinned.skillPrefix}}build-extension` skill; this file is how it should
work and look.

## The panel's sizes

- A panel opens at **600 × 400** beside the chat. It can be docked as narrow as **320** and
  stretched wide on the canvas. Tailwind's breakpoints follow the panel's own width, not the
  window's.
- **Design for 320 px first.** The full core workflow must be usable by touch at this
  phone-sized panel width. Use controls that are easy to tap and visible without hover.
  Use one column. Opening a row shows its detail in place of the list, with a Back button
  (`ChevronLeft` and the list's name). Keep controls fully visible. A wide table can scroll
  inside its own container while the rest of the panel fits the width.
- **Wide, use the room** instead of stretching the narrow layout: from `md:` (768px) the list sits
  beside its detail (`md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]`), and tables show more
  columns.
- **400 tall.** What leads is in the first 400px. Keep the toolbar in view and scroll the list in
  its own region (`min-h-0 flex-1 overflow-auto`, or `scroll-area`), not the whole page.
- Sketch at these sizes too. The sketch is an artifact, but these are its sizes: in its review
  (`SKILL.md` section 9) screenshot it at 320, 600 and 1000, each light and dark.
  Show it only after a round with no findings. If the same finding survives three fixes, don't
  show the sketch: say in the chat what still fails and ask what to do.

## What the frame draws, and what you draw

{{brand.name}} draws the panel's frame: the header with the extension's icon and the item's name,
the ⋯ menu (Reload, Rename…, Keep in workspace…, Archive, Delete…), the states where the panel
can't run or the item can't be changed (didn't load, removed, archived, read-only), the bands
about data sources, the notice when a file changed elsewhere, and the Undo notice after a change.

Never draw any of these yourself: no title bar, no heading with the item's name, no rename,
archive or delete controls of your own, no banner for those states, no Undo or "Saved" toast of
your own. Start with the content: a toolbar row, then what leads.

**Words in the panel.** Text in the panel calls you "the agent", never any other name, and calls
what you built an "extension". {{brand.name}}'s own screens name the product through a token the
panel doesn't have, so never type the product's name: word the sentence without it ("this
workspace", "the agent").

## The shipped controls and marks

- **The kit is the same as an artifact's**: the bundled shadcn components, as shadcn ships them,
  with `lucide-react`, Recharts through the chart component, Markdown and Mermaid. Every component
  and when to use it, charts and dense data are in `references/components.md`. Use them as they are;
  don't restyle or rewrite them.
- **The toolbar**: one row at the top, `flex items-center gap-2 p-2` with `border-b`: search
  first (it grows), then filters, then the primary action (`Button size="sm"`), then **Refresh**,
  then `⋯` (`DropdownMenu`) for the rest. At 320 the search shrinks to an icon button that opens
  it, and secondary actions move into the `⋯` menu; the primary action and Refresh stay.
- **Icon buttons** in the toolbar: `Button variant="ghost" size="icon"` with a 16px Lucide icon,
  an `aria-label` and a `tooltip`.
- **Marks**: inside the panel only `lucide-react` (the frame draws its own icons). Use the marks of
  `SKILL.md` with their one meaning each. Don't draw the extension's own icon in the panel: the
  header already shows it.
- **Charts** use `var(--chart-1)` … `var(--chart-5)`, the same series colour for the same thing
  in every chart of the panel.
- **A canvas drawing** (the rare thing that can't use a class): read the colours from
  `{{brand.pinned.extensionGlobal}}.theme.get()` and draw again on
  `{{brand.pinned.extensionGlobal}}.theme.onChange`.

## Record actions and selection

- **Use the top toolbar for the current view.** Keep its primary action in view. Use the
  toolbar's `⋯` for secondary actions that apply to the view, and the row or detail for
  actions on a record. Whole-item actions belong in the frame's menu.
- **Use right-click as a shortcut** when a row or card has useful actions such as Duplicate,
  Move or Copy link. Provide the same actions through a visible control such as a row `⋯`
  button that works with touch and keyboard. Make the target clear if an action can apply
  to one record or to a selection.
- **Add multi-select for a useful bulk action.** Use a checkbox or a visible selection mode so
  opening a record and selecting it for a bulk action are distinct. Show the selected count
  with the bulk actions and keep them reachable at 320 px. If there is a Select all control,
  state whether it applies to the current results or a larger set.

## "Refresh" in every panel

- **Every panel has a visible Refresh**: the toolbar's icon button (`RefreshCw`, `aria-label`
  "Refresh", tooltip "Refresh"), in every state, including the empty state and the error state. It
  calls `host.actions.refresh()`.
- **While it runs** the icon turns (`animate-spin motion-reduce:animate-none`) and the button can't
  be pressed again. What is on screen stays; no skeleton over data that is already shown.
- **A refresh changes the data, not where the person is.** The panel is not reloaded: the new rows
  arrive through the data-change event and are drawn in place. Keep the selection, the scroll
  position, the search text, the filter and sort, the open detail, the slide or tab, and focus.
- **If what they were on is gone**, select its nearest surviving neighbour (the next one, or the
  previous one at the end) and say so briefly above the content, in `text-xs
  text-muted-foreground`: "*Jane Doe* is no longer in the sheet. Showing *John Smith*." The line
  goes at the next action.
- Keep the tab, filter and sort in the panel's own storage, so reopening the panel lands in the
  same place.

## Landing on a record, and showing what changed

- **Landing on a record** (the agent, a search result or another panel asks): select it, scroll it
  into view and mark it.
- **A "show me" request**: centre the record and pulse a `ring-2 ring-ring` around it, five short
  pulses then a short hold, then nothing. Under reduced motion, hold a steady ring for the same
  time instead.
- **What the agent changed** gets the brief mark of `SKILL.md` (Motion), so the person sees it
  happen.

## Data source states

For an item whose data is in a file or on a server. Some states the frame draws; draw the rest
yourself, as here.

| State | The frame shows | The panel |
|---|---|---|
| The only data source can't be found | The broken state, with Locate… | Nothing of its own |
| One of several can't be found, or no longer matches its layout | A band above the panel naming it, and what is unavailable | Keeps working. Controls for the actions that need it are disabled, with a tooltip naming what they need ("Needs *Call log*") |
| Changed outside {{brand.name}} | The notice "*Contacts sheet* has changed. Refresh" | Doesn't redraw by itself; waits for Refresh |
| A declared action the panel called changed the data | The Undo notice ("Added *Jane Doe*. Undo") | No toast or success line of its own |
| The panel changed its own records with the data commands | Nothing: there is no Undo notice for these | Confirm a delete with `alert-dialog`, naming what goes; other changes show in place |
| Rows with problems | Nothing | The row stays readable; beside the affected value a `TriangleAlert` and the short reason in `text-xs text-destructive`; the row offers **Ask the agent to fix** (`Button variant="outline" size="sm"`). With several, the toolbar shows "3 rows need attention", which filters to them |
| The file doesn't exist yet | Nothing | The empty state, not an error: that there is no data yet and the first action ("No contacts yet" and "Add contact") |
| A formula's result | Nothing | The value as stored, with no mark of its own |
| Only read access | Nothing | No editing controls |
| A server or a read failed | Nothing | The error state for the part that failed, with its message and Try again; the rest of the panel stays usable |
| A write refused | Nothing | The refusal's message beside what was refused; the input stays as typed |

## At the `extension_screenshot` check

Screenshot `sample/` at 320, 600 and 1000 px, each with `theme: "light"` and
`theme: "dark"`. Compare with the approved sketch (the same content, layout and states) and with
{{brand.name}}'s own screens. The panel's header sits above your content in the real panel, so
your content should look like the next row of the same screen. Then run the checks of `SKILL.md`
section 9.

In both the sketch and the installed panel, check the 320 px workflow with realistic content.
Check that people can find and open a record, get back to the list, reach the primary action and
overflow menus, and act on one or several records where supported. Check for clipped controls and
horizontal scrolling outside a dense table. Use an interactive preview when available to try the
steps with touch or keyboard. Screenshots only verify what is visible.
