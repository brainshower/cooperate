// The drag fixture's panel: the open set's groups side by side, each with its
// things in order. A thing is dragged to another group or place with dnd-kit
// from the UI kit; the drop is saved with one cate.data.edit of that thing's
// record, and what is shown comes from what is stored (cate.data.onChange).
// A refused save puts the thing back. Everything a test reads is on a data-*
// attribute; data-drops counts every drag that ended (dropped or cancelled),
// saved or not, so a test can wait for a drop that saves nothing.
import { useCallback, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors } from "@dnd-kit/core"
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"

const cate = window.cooperate
// New on every load of the page: a reload changes it, a change to the data does not.
const loadId = Math.random().toString(36).slice(2, 10)

const inGroup = (things, group, except) => Object.entries(things).filter(([id, thing]) => thing.group === group && id !== except).sort((a, b) => a[1].order - b[1].order)

/** The group and order a thing takes when dropped on another thing or on a group. */
function place(things, id, overId) {
  if (overId === id) return null
  const target = things[overId]
  const group = target ? target.group : overId
  const siblings = inGroup(things, group, id)
  let index = target ? siblings.findIndex(([sibling]) => sibling === overId) : siblings.length
  if (target && things[id].group === group && things[id].order < target.order) index += 1
  const before = siblings[index - 1] ? siblings[index - 1][1].order : undefined
  const after = siblings[index] ? siblings[index][1].order : undefined
  const order = before === undefined ? (after === undefined ? 1 : after - 1) : after === undefined ? before + 1 : (before + after) / 2
  return { group, order }
}

function Thing({ id, thing }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <div ref={setNodeRef} data-thing={id} data-name={thing.name} data-dragging={isDragging ? "true" : undefined} {...attributes} {...listeners}
      className="flex items-center rounded border bg-card px-2 text-card-foreground select-none"
      style={{ height: 40, marginBottom: 8, touchAction: "none", opacity: isDragging ? 0.4 : 1, transform: CSS.Transform.toString(transform), transition }}>{thing.name}</div>
  )
}

function Group({ id, group, things }) {
  const { setNodeRef } = useDroppable({ id })
  return (
    <div ref={setNodeRef} data-group={id} data-name={group.name} className="rounded border bg-muted" style={{ width: 180, minHeight: 320, padding: 8 }}>
      <div style={{ height: 24 }}>{group.name}</div>
      <SortableContext items={things.map(([thing]) => thing)} strategy={verticalListSortingStrategy}>
        {things.map(([thingId, thing]) => <Thing key={thingId} id={thingId} thing={thing} />)}
      </SortableContext>
    </div>
  )
}

const underPointer = args => { const hit = pointerWithin(args); return hit.length ? hit : closestCorners(args) }

function App() {
  const [context, setContext] = useState(null)
  const [stored, setStored] = useState(null)
  const [held, setHeld] = useState(null)
  // Where the held thing would land, and where a dropped thing is until its save is answered.
  const [preview, setPreview] = useState(null)
  const [saves, setSaves] = useState(0)
  const [drops, setDrops] = useState(0)
  const [refused, setRefused] = useState("")
  const [changes, setChanges] = useState(0)
  const itemId = context?.item?.id ?? ""
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const load = useCallback(async () => {
    if (!itemId) return
    const page = await cate.data.records({ item: itemId, limit: 200 })
    if (page && page.ok === false) return
    const groups = {}
    const things = {}
    for (const record of page.records) {
      if (record.kind === "group") groups[record.id] = record.fields
      else things[record.id] = record.fields
    }
    setStored({ groups, things })
  }, [itemId])

  useEffect(() => { cate.panel.context().then(setContext) }, [])
  const known = context !== null
  useEffect(() => {
    if (!known) return
    if (!itemId) { cate.panel.ready(); return }
    load().then(() => cate.panel.ready())
    // One path for everything that changes the data: this panel's own save, an agent, a hand edit.
    return cate.data.onChange(() => {
      setChanges(count => count + 1)
      load().then(() => setPreview(current => (current && current.saved ? null : current)))
    })
  }, [known, itemId, load])

  const things = stored?.things ?? {}
  const shown = preview && things[preview.id] ? { ...things, [preview.id]: { ...things[preview.id], group: preview.group, order: preview.order } } : things

  const hover = event => {
    if (!event.over) return
    const next = place(shown, event.active.id, event.over.id)
    if (next && next.group !== shown[event.active.id].group) setPreview({ id: event.active.id, ...next })
  }
  const drop = async event => {
    const id = event.active.id
    setDrops(count => count + 1)
    setHeld(null)
    const next = (event.over && place(shown, id, event.over.id)) || (preview && preview.id === id ? { group: preview.group, order: preview.order } : null)
    const before = things[id]
    if (!next || (next.group === before.group && next.order === before.order)) { setPreview(null); return }
    // Shown in its new place while the save is on its way.
    setPreview({ id, ...next, saved: true })
    setRefused("")
    setSaves(count => count + 1)
    const set = {}
    if (next.group !== before.group) set.group = next.group
    if (next.order !== before.order) set.order = next.order
    const result = await cate.data.edit({ item: itemId, record: id, set })
    if (result && result.ok === false) {
      // Refused: nothing was stored, so the thing is back where it was.
      setRefused(JSON.stringify({ code: result.code, field: result.field, reason: result.reason }))
      setPreview(null)
    }
  }

  const groups = Object.entries(stored?.groups ?? {}).sort((a, b) => a[1].order - b[1].order)
  return (
    <div data-panel="drag" data-loaded={stored !== null ? "true" : "false"} data-item={itemId} data-load-id={loadId}
      data-saves={saves} data-drops={drops} data-refused={refused} data-changes={changes} className="min-h-screen bg-background text-sm text-foreground">
      <DndContext sensors={sensors} collisionDetection={underPointer} onDragStart={event => setHeld(event.active.id)} onDragOver={hover}
        onDragEnd={drop} onDragCancel={() => { setDrops(count => count + 1); setHeld(null); setPreview(null) }}>
        <div style={{ display: "flex", gap: 16, padding: 16 }}>
          {groups.map(([id, group]) => <Group key={id} id={id} group={group} things={inGroup(shown, id)} />)}
        </div>
        <DragOverlay dropAnimation={null}>
          {held && things[held] ? <div className="flex items-center rounded border bg-card px-2 text-card-foreground shadow" style={{ height: 40 }}>{things[held].name}</div> : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
