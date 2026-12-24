---
name: {{brand.pinned.skillPrefix}}artifact
description: >-
  Read this whenever the user asks you to compare several options (vendors, plans, products,
  approaches), to show or chart numbers, to lay out a table they will scan, to build a dashboard,
  to draw a diagram, to track tasks in a checklist or planner, to arrange or reorder things by
  dragging them, or to calculate something with a small tool. Read it before you answer any of these with a table or a list of figures in the
  chat. In {{brand.name}} you show these as an artifact, one self-contained .jsx or .html file
  that opens beside the chat in {{brand.name}}'s theme. Covers when to make one, how to write it, the data block, testing its logic, dragging, naming,
  checking it with screenshots, when to open it, and reading changes the user sends back.
  Not for a request to build an extension or an app: read {{brand.pinned.skillPrefix}}build-extension for those.
---

# Artifacts

An artifact is one file you write that {{brand.name}} renders in a viewer beside the chat. It runs in
an isolated frame: no network, no workspace files, no {{brand.name}} APIs. Everything it needs is
either in the file or in the bundled libraries listed below.

Tools: `artifact_create`, `artifact_screenshot`, `artifact_open`, `artifact_show`, `artifact_list`,
`artifact_rename`, `artifact_changes`. (From a shell: `{{brand.pinned.cliCommand}} artifact <command>`.) There is no delete;
only the user deletes an artifact.

## When to make an artifact

Anything visual is better shown than described. Make an artifact when the answer is a chart, a
comparison of several options, a table the user will scan, a dashboard, a diagram, a small
interactive tool (calculator, planner, checklist), or anything the user will want to look at and
use rather than read. Keep plain answers in the chat.

When the user asks for an extension or an app, don't make an artifact: read the
`{{brand.pinned.skillPrefix}}build-extension` skill and follow it.

## When an artifact should become an extension

An artifact shows something once; it keeps nothing between chats. An extension is installed in
{{brand.name}}, keeps its own data and can be opened again any time. Offer to make an artifact an
extension when you see one of these signs:

- the user keeps coming back to the same artifact;
- the user keeps asking you to add data to it;
- the user asks it to remember or save things.

Make the offer **once**, in one line in the chat, after you have done what they asked ("This could
be an extension that keeps its data: want me to build it?"). Don't use `ask_user` for it. If the
user says yes, read the `{{brand.pinned.skillPrefix}}build-extension` skill and follow it. If the user declines or doesn't
take it up, don't offer again for that artifact in this chat; carry on with the artifact.

## How to write one

Read `{{brand.pinned.skillPrefix}}design` and its `references/artifacts.md` before the first sketch, before you write the file. Keep them open while building, with its `references/components.md`: they say how the artifact should work and look, which components there are and what the frame doesn't allow.

- **One file.** `artifact_create` returns the file to write: `artifact.jsx` (default, a React
  component) or `artifact.html` (kind `html`). Write the whole artifact into that one file.
- **JSX:** `export default` a React component. It is compiled in the frame; TypeScript syntax is
  not needed.
- **Only these libraries**, imported exactly by these names:
  - `react` (React 18; hooks via `import { useState } from "react"`)
  - `@/components/ui/<name>` for the components `references/components.md` of `{{brand.pinned.skillPrefix}}design` lists
  - `@/lib/utils` for `cn`
  - `recharts`, through shadcn's chart (`ChartContainer`, `ChartTooltip`, `ChartTooltipContent`
    from `@/components/ui/chart`)
  - `lucide-react` for icons
  - dnd-kit, for things the user drags (see "Dragging things"):
    - `@dnd-kit/core`: the drag itself: `DndContext`, `useDraggable`, `useDroppable`, sensors
    - `@dnd-kit/sortable`: reordering in a list or between groups: `SortableContext`, `useSortable`
    - `@dnd-kit/modifiers`: snapping to a grid and keeping a drag inside its area
    - `@dnd-kit/utilities`: `CSS.Transform.toString`, for the style of a thing being dragged
  - `@/components/markdown` (`Markdown`, renders GFM and ```mermaid blocks) and
    `@/components/mermaid` (`Mermaid` with a `chart` string)
  - `artifact` for `useArtifactData` (see the data block)
  Anything else (D3, lodash, a CDN URL, `fetch`) is not available; an unknown import shows
  "module not available".

For interactive artifacts, put `data-context-id` and `data-context-label` on the elements the user can select, such as rows or cards. Use a stable item ID and a short visible label. {{brand.name}} includes marked ancestors and highlighted text in its Context Service capture. If a single item stays selected after focus moves, mark it with `data-context-selected="true"` until the selection clears.

## Data in the artifact

- Data is a snapshot written into the file. Pull it with a script or a tool (read the CSV, query,
  compute) and write the records out; never retype numbers by hand.
- Keep everything the user can change in the **data block**, one JSON value:
  - JSX: `export const data = { … }` and read it with
    `const [value, setValue] = useArtifactData()` from `artifact`.
  - HTML: `<script type="application/json" id="artifact-data">{ … }</script>` and
    `window.artifactData.get()` / `window.artifactData.set(value)`.
- The data block must be plain JSON (no functions, dates as strings) and under 1 MB.
- Things that are only view state (the open tab, a hover) stay in ordinary `useState`.

## Logic: plain functions, tested first

If the artifact works anything out (a total, a score, a filter, a sort, where a dragged thing
lands), that code is logic, and it is tested before it goes into the artifact's file:

1. Write the functions in a scratch module of your own (`/tmp/<artifact>/logic.mjs`), as plain
   functions with nothing from React in them.
2. Write a test beside it with `node:assert`. Write down the value you expect for each case before
   you run it, and include the edge cases: nothing at all, one item, a tie, the largest and
   smallest values. Printing results and reading them is not a test.
3. Run it with `node` until every assertion passes.
4. Then write the artifact, with the functions pasted in unchanged.

Do this even when the code looks simple. A screenshot shows the result for the sample data only,
and the user acts on what the artifact tells them: a tip calculator's rounding or a comparison's
scoring should be known to be right before anyone sees it. Writing the artifact first and testing
afterwards is not the same: by then the test is checking what you already decided.

When you change one of these functions later (a fix, a case the user found), change it in the
scratch module, run the test again, and paste it in again. If you have no shell to run a test in,
tell the user in one line that the logic is untested.

## Dragging things

When the user should move things themselves (place them anywhere on an area, move them between
groups, reorder a list), build it with dnd-kit. It works by pointer, touch and keyboard, in a
React artifact only.

- **A free-form area:** `useDraggable` on each thing, drawn at its stored position. On drop, add
  the drag's `delta` to that position.
- **Groups and lists:** `useDroppable` on each group, and `useSortable` on each thing, inside one
  `SortableContext` per group (one in all for a single list).
- **Between groups:** a list only moves the things that are in it, so a thing held over another
  group would jump back to its own. Draw what follows the pointer in a `DragOverlay`, and while a
  thing is over another group, show it in that group from the artifact's own state (`useState`),
  as the example below does. Find what the pointer is over with `pointerWithin`, falling back to
  `closestCorners` for the keyboard, which has no pointer.
- **Snapping and limits:** `@dnd-kit/modifiers`: `createSnapModifier` for a grid,
  `restrictToParentElement` to keep things inside their area, `restrictToVerticalAxis` for a list.
- **Sensors:** a `PointerSensor` with `activationConstraint: { distance: 5 }`, so a click on a
  thing is still a click, and a `KeyboardSensor` (with `sortableKeyboardCoordinates` for sortable
  things), so everything can be moved without a pointer.
- **Scrolling:** the area scrolls inside its own container (a set height and `overflow-auto`),
  not the page.
- **Write the new place once, on drop.** While a thing is dragged, dnd-kit moves it with a
  transform; nothing is stored. In `onDragEnd`, write the thing's new place to the data block with
  one `setValue`. Never write to the data block while dragging (`onDragMove`, `onDragOver`): what
  is shown meanwhile lives in `useState`, and `onDragCancel` drops it.

### How to store where a thing is

- **Keep each draggable thing under its own id, never as a position in an array.** The data block
  holds an object keyed by id (`things: { t1: { … }, t2: { … } }`). Moving one thing then changes
  only that thing, so what the user sends back is small and names it; in an array, one move
  rewrites every thing after it.
- **A thing's place is stored as fields of the thing**, chosen to fit the layout:

  | Layout | Place fields |
  |---|---|
  | Free-form area | a position: `x`, `y` |
  | Discrete groups | which group and the order in it: `group`, `order` |
  | One ordered list | `order` |
  | Grid of cells | `row`, `column` |
  | Nesting | `parent`, `order` |

  These field names are examples. Name the fields to suit what you build (`lane`, `stage`,
  `left`, `top`).
- **Groups the user can add, rename or reorder are things too**, each with its own id and its own
  `order`. A thing's `group` holds the group's id.
- **`order` is a number.** A move gives the thing the number halfway between its new neighbours;
  one less than the first when it goes to the top, one more than the last when it goes to the
  end. The other things keep their numbers. Renumber the siblings 1, 2, 3 … only when two
  neighbours are closer than 0.000001.
- **The display is derived.** Draw by filtering on the group and sorting on `order`; never keep a
  second, arranged copy of the things.

### Test the logic, and ask the user to try it

Moving and reordering are logic: write them as plain functions and test them first, as "Logic:
plain functions, tested first" says. Test at least these cases: moving into an empty group, moving
to the top, dropping a thing onto itself (nothing changes), and renumbering when two orders get
too close.

A screenshot cannot drag: it shows the layout, not how dragging feels. When you show a draggable
artifact, ask the user in one line to try the dragging and say what is off ("Try dragging a few:
tell me if anything lands in the wrong place").

### A draggable example

```jsx
import { useState } from "react"
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors } from "@dnd-kit/core"
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "@/lib/utils"
import { useArtifactData } from "artifact"

export const data = {
  groups: { g1: { title: "Now", order: 1 }, g2: { title: "Next", order: 2 }, g3: { title: "Later", order: 3 } },
  things: {
    t1: { text: "Book the venue", group: "g1", order: 1 },
    t2: { text: "Send the invitations", group: "g1", order: 2 },
    t3: { text: "Order the catering", group: "g2", order: 1 },
  },
}

// The four functions below were tested in the shell before pasting: into an empty group, to the
// top, onto itself, and renumbering.
export function idsIn(things, group) {
  return Object.keys(things).filter((id) => things[id].group === group).sort((a, b) => things[a].order - things[b].order)
}

export function orderBetween(before, after) {
  if (before === undefined && after === undefined) return 1
  if (before === undefined) return after - 1
  if (after === undefined) return before + 1
  return (before + after) / 2
}

// Where `id` lands when dropped on `over`, a thing or a group: the group, and the index among
// the group's other things. Null when dropped onto itself.
export function landing(things, id, over) {
  if (over === id) return null
  if (!things[over]) return { group: over, index: idsIn(things, over).filter((other) => other !== id).length }
  const group = things[over].group
  const all = idsIn(things, group)
  const index = all.filter((other) => other !== id).indexOf(over)
  const movingDown = things[id].group === group && all.indexOf(id) < all.indexOf(over)
  return { group, index: movingDown ? index + 1 : index }
}

// The things after `id` moves to `index` in `group`. Only `id` changes, unless two orders got
// closer than 0.000001: then the group is renumbered 1, 2, 3 …
export function move(things, id, group, index) {
  const others = idsIn(things, group).filter((other) => other !== id)
  const at = Math.max(0, Math.min(index, others.length))
  const order = orderBetween(things[others[at - 1]]?.order, things[others[at]]?.order)
  const next = { ...things, [id]: { ...things[id], group, order } }
  const ids = [...others.slice(0, at), id, ...others.slice(at)]
  const tooClose = ids.some((other, i) => i > 0 && next[other].order - next[ids[i - 1]].order < 0.000001)
  if (tooClose) ids.forEach((other, i) => { next[other] = { ...next[other], order: i + 1 } })
  return next
}

function Thing({ id, text }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <li
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("touch-none select-none rounded-md border bg-card p-2 text-sm", isDragging && "opacity-40")}
    >
      {text}
    </li>
  )
}

function Group({ id, title, ids, things }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <section ref={setNodeRef} className={cn("rounded-lg border bg-muted p-3", isOver && "border-primary")}>
      <h2 className="mb-2 text-sm font-medium">{title}</h2>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="grid min-h-10 gap-2">
          {ids.map((thing) => <Thing key={thing} id={thing} text={things[thing].text} />)}
        </ul>
      </SortableContext>
    </section>
  )
}

// What the pointer is over; the keyboard has no pointer, so then the nearest.
const underPointer = (args) => {
  const hit = pointerWithin(args)
  return hit.length ? hit : closestCorners(args)
}

export default function Groups() {
  const [value, setValue] = useArtifactData()
  // While a thing is held: which one, and the things as they would be if it were dropped now.
  // This is the artifact's own state; the data block is written once, on drop.
  const [held, setHeld] = useState(null)
  const [preview, setPreview] = useState(null)
  const things = preview ?? value.things
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const groups = Object.keys(value.groups).sort((a, b) => value.groups[a].order - value.groups[b].order)
  const letGo = () => { setHeld(null); setPreview(null) }

  // Over another group: show the thing there, so that group's list makes room for it.
  function onDragOver({ active, over }) {
    const to = over && landing(things, active.id, over.id)
    if (to && to.group !== things[active.id].group) setPreview(move(things, active.id, to.group, to.index))
  }

  // Once, on drop.
  function onDragEnd({ active, over }) {
    const to = over && landing(things, active.id, over.id)
    const next = to ? move(things, active.id, to.group, to.index) : things
    letGo()
    if (next !== value.things) setValue({ ...value, things: next })
  }

  return (
    <DndContext sensors={sensors} collisionDetection={underPointer} onDragStart={({ active }) => setHeld(active.id)}
      onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={letGo}>
      <div className="grid gap-4 p-4 md:grid-cols-3 md:p-6">
        {groups.map((group) => (
          <Group key={group} id={group} title={value.groups[group].title} ids={idsIn(things, group)} things={things} />
        ))}
      </div>
      <DragOverlay>
        {held ? <div className="rounded-md border bg-card p-2 text-sm shadow-md">{things[held].text}</div> : null}
      </DragOverlay>
    </DndContext>
  )
}
```

## Naming

Give each artifact a short label that says what it is ("Vendor comparison", "Q3 revenue",
"Tip calculator"), not "Chart" or "Artifact 1". The folder name defaults to a slug of the label;
pass `folder` (a-z, 0-9, -) only to choose a different one. Rename with `artifact_rename`.

## Check it before the user sees it

1. The tests of the artifact's logic pass ("Logic: plain functions, tested first"). If you changed a
   function since they last ran, run them again first.
2. `artifact_screenshot` the artifact (it renders the latest file, even before it is ready, and
   opens nothing).
3. Reopen `{{brand.pinned.skillPrefix}}design` and its `references/artifacts.md` at the `artifact_screenshot` check. Compare with {{brand.name}}’s own screens in light and dark. Compare what you see with what was asked. When layout matters, screenshot at several widths
   (`width: 360`, the default 720, and `1200`). **A sketch of an extension** is reviewed at the panel's sizes instead, and shown only once it passes (`{{brand.pinned.skillPrefix}}build-extension`, "The proposal and the sketch").
4. Fix what is wrong and screenshot again. Stop after **three** rounds; then show the best version
   and say what is still off (an extension's sketch is not shown until it passes).
5. Then `artifact_open` (first time) or `artifact_show` (already open).

If your model does not take images, use the result's `errors`, `loadFailures` and `outline`: no
errors, no blocked requests, and an outline that lists the headings, labels and values you
expect. An empty outline means it rendered blank.

## When to open it

- `artifact_open` when it is ready (checked), so it appears beside the chat. `artifact_open`
  always marks the file as it is now ready, so the viewer shows your latest version at once.
- After a change **the user asked for**, `artifact_open` again: it reopens beside the chat if they
  closed it, or comes into view if it is open, showing the changed version. You don't need
  `artifact_show` as well.
- After a change **you made on your own** (a fix, a follow-up tweak), call `artifact_show`: an
  open viewer updates in place and nothing new opens.
- While you write, the user keeps seeing the last ready version; they see your new one only after
  `artifact_show` / `artifact_open` (or when your turn ends).

## Changes the user sends back

The user can change values inside an artifact and send them to you with a note. You then get a
brief naming the artifact (`review-released`, with the note and the call to make next). Read the
changes with `artifact_changes`: `changes` holds `delta` (a JSON Patch, RFC 6902, from the baseline
to the user's data), `note` (null when they added none), `baseline` (the data the delta starts
from) and `sentAt`; it is null when the user has sent nothing. Apply the delta to the baseline to
get the user's data: the artifact file itself is never changed by a send.

Act on the delta and the note, and usually write the new values into the data block so the artifact
reopens with them; then `artifact_show` (or `artifact_open` if the user asked you to change it).
Your new version replaces what the user has on screen, so write every value they sent, not only
the ones you acted on. If you leave the file alone, the user's next send carries only what they
changed after this one.

## Example

```jsx
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { useArtifactData } from "artifact"

export const data = { bill: 48.5, tipPercent: 18, people: 2 }

// Tested in the shell before pasting: perPerson({ bill: 48.5, tipPercent: 18, people: 2 }) → 28.62
export function perPerson({ bill, tipPercent, people }) {
  const total = bill * (1 + tipPercent / 100)
  return Math.round((total / Math.max(1, people)) * 100) / 100
}

export default function TipCalculator() {
  const [value, setValue] = useArtifactData()
  const update = (key) => (next) => setValue({ ...value, [key]: next })
  return (
    <div className="p-4 md:p-6">
      <Card className="mx-auto max-w-md">
        <CardContent className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="bill">Bill</Label>
            <Input id="bill" type="number" value={value.bill} onChange={(e) => update("bill")(Number(e.target.value) || 0)} />
          </div>
          <div className="grid gap-2">
            <Label>Tip: {value.tipPercent}%</Label>
            <Slider min={0} max={30} step={1} value={[value.tipPercent]} onValueChange={([v]) => update("tipPercent")(v)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="people">People</Label>
            <Input id="people" type="number" min={1} value={value.people} onChange={(e) => update("people")(Number(e.target.value) || 1)} />
          </div>
          <p className="text-2xl font-semibold">{perPerson(value).toFixed(2)} <span className="text-sm font-normal text-muted-foreground">each</span></p>
        </CardContent>
      </Card>
    </div>
  )
}
```
