// The notes fixture's panel: the open board's notes, a "+ Note" button, who
// made the last change, and what the frame told it (item, record, read-only).
// Everything a test reads is on a data-* attribute.
import { useCallback, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@/components/ui/button"

const cate = window.cooperate
// New on every load of the page: a reload changes it, a re-colour does not.
const loadId = Math.random().toString(36).slice(2, 10)
const WRITE_WHILE_LOADING = "Add a note while loading"

function App() {
  const [context, setContext] = useState(null)
  const [notes, setNotes] = useState(null)
  const [last, setLast] = useState(null)
  const [changes, setChanges] = useState(0)
  const [themeChanges, setThemeChanges] = useState(0)
  const [mark, setMark] = useState("")
  const [refused, setRefused] = useState("")
  const [wroteWhileLoading, setWroteWhileLoading] = useState("")
  const [openedWhileLoading, setOpenedWhileLoading] = useState("")
  // How many times the frame said "land on this record", and the last record it named.
  const [recordEvents, setRecordEvents] = useState(0)
  const [landedOn, setLandedOn] = useState("")
  const itemId = context?.item?.id ?? ""

  const load = useCallback(async () => {
    if (!itemId) return
    const page = await cate.data.records({ item: itemId, kind: "note", limit: 200 })
    if (page && page.ok === false) { setRefused(page.code); return [] }
    setNotes(page.records)
    return page.records
  }, [itemId])

  useEffect(() => {
    const read = () => cate.panel.context().then(setContext)
    read()
    cate.storage.panel.get("mark").then(value => setMark(typeof value === "string" ? value : ""))
    const stops = [
      cate.panel.onContextChange(read),
      cate.panel.onOpenRecord(record => {
        setRecordEvents(count => count + 1)
        setLandedOn(record)
        setContext(current => (current ? { ...current, record } : current))
      }),
      cate.theme.onChange(() => setThemeChanges(count => count + 1)),
    ]
    return () => stops.forEach(stop => stop())
  }, [])

  const known = context !== null
  useEffect(() => {
    if (!known) return
    if (!itemId) { cate.panel.ready(); return }
    load().then(async records => {
      // A board holding this note asks the panel to save one more while it is
      // still loading: what a render that is only looked at must never keep.
      if (records.some(note => note.summary === WRITE_WHILE_LOADING)) {
        const result = await cate.data.add({ item: itemId, kind: "note", set: { x: 300, y: 300 }, body: "Written while loading" })
        setWroteWhileLoading(result && result.ok === false ? `refused (${result.code})` : "saved")
        // And asks for its own board to be opened: a render that is only looked at opens nothing.
        const opened = await cate.extension.open({ item: itemId })
        setOpenedWhileLoading(opened && opened.ok === false ? `refused (${opened.code})` : opened && opened.panelId ? "a panel" : "no panel")
        await load()
      }
      cate.panel.ready()
    })
    return cate.data.onChange(change => {
      setLast(change.by)
      setChanges(count => count + 1)
      load()
    })
  }, [known, itemId, load])

  const add = async () => {
    const count = notes ? notes.length : 0
    const result = await cate.data.add({ item: itemId, kind: "note", set: { x: 20 + count * 10, y: 20, color: "yellow" }, body: `Panel note ${count + 1}` })
    setRefused(result && result.ok === false ? result.code : "")
  }
  const remember = async () => {
    await cate.storage.panel.set("mark", loadId)
    setMark(loadId)
  }

  return (
    <div
      data-panel="notes"
      data-load-id={loadId}
      data-loaded={notes !== null || (known && !itemId) ? "true" : "false"}
      data-item={itemId}
      data-item-name={context?.item?.name ?? ""}
      data-record={context?.record ?? ""}
      data-read-only={context?.readOnly ?? ""}
      data-record-events={recordEvents}
      data-landed-on={landedOn}
      data-theme-changes={themeChanges}
      data-mark={mark}
      data-refused={refused}
      className="min-h-screen space-y-3 bg-background p-3 text-sm text-foreground"
    >
      <div className="flex gap-2">
        <Button data-add-note size="sm" disabled={!itemId || context?.readOnly !== null} onClick={add}>+ Note</Button>
        <Button data-remember size="sm" variant="outline" onClick={remember}>Remember</Button>
      </div>
      <p
        data-last-change
        data-change-count={changes}
        data-by-kind={last?.kind ?? ""}
        data-by-name={last?.name ?? ""}
        data-by-through={last?.through ?? ""}
      >
        {last ? `Last change by ${last.kind === "agent" ? last.name : last.through ? `you, through ${last.through}` : last.kind === "user" ? "you" : last.kind}` : "No changes yet"}
      </p>
      {wroteWhileLoading && <p data-wrote-while-loading={wroteWhileLoading}>Write while loading: {wroteWhileLoading}</p>}
      {openedWhileLoading && <p data-opened-while-loading={openedWhileLoading}>Open while loading: {openedWhileLoading}</p>}
      <ul data-notes>
        {(notes ?? []).map(note => (
          <li key={note.id} data-note={note.id} data-color={note.fields.color ?? ""} data-due={note.fields.due ?? ""}>{note.summary}</li>
        ))}
      </ul>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
