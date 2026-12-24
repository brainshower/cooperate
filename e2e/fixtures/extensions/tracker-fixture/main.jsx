// The tracker fixture's panel: every record of the open pipeline or contact
// list, and who made the last change (with the extension it came through).
import { useCallback, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"

const cate = window.cooperate

function App() {
  const [context, setContext] = useState(null)
  const [records, setRecords] = useState(null)
  const [last, setLast] = useState(null)
  const [changes, setChanges] = useState(0)
  const itemId = context?.item?.id ?? ""

  const load = useCallback(async () => {
    if (!itemId) return
    const page = await cate.data.records({ item: itemId, limit: 200 })
    setRecords(page && page.ok === false ? [] : page.records)
  }, [itemId])

  useEffect(() => { cate.panel.context().then(setContext) }, [])
  const known = context !== null
  useEffect(() => {
    if (!known) return
    if (!itemId) { cate.panel.ready(); return }
    load().then(() => cate.panel.ready())
    return cate.data.onChange(change => {
      setLast(change)
      setChanges(count => count + 1)
      load()
    })
  }, [known, itemId, load])

  return (
    <div data-panel="tracker" data-loaded={records !== null ? "true" : "false"} data-item={itemId} data-kind={context?.item?.kind ?? ""}
      className="min-h-screen space-y-3 bg-background p-3 text-sm text-foreground">
      <p
        data-last-change
        data-change-count={changes}
        data-by-kind={last?.by?.kind ?? ""}
        data-by-through={last?.by?.through ?? ""}
        data-changed-records={(last?.changes ?? []).map(change => change.record).filter(Boolean).join(",")}
      >
        {last ? "Changed" : "No changes yet"}
      </p>
      <ul>
        {(records ?? []).map(record => (
          <li key={record.id} data-record={record.id} data-record-kind={record.kind}>{record.fields.name}</li>
        ))}
      </ul>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
