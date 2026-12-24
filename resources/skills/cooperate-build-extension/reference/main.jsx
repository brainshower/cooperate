// One panel for every kind of item: it asks which item it shows and draws the
// view for that item's kind. The header, the item's name and the ⋯ menu are
// drawn by the frame around this panel, not here.
import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { LendingCircle } from "./LendingCircle.jsx"
import { Overview } from "./Overview.jsx"
import { ReadingList } from "./ReadingList.jsx"
import { Loading, Nothing } from "./States.jsx"

const {{brand.pinned.extensionGlobal}} = window.{{brand.pinned.extensionGlobal}}

const VIEWS = { "reading-list": ReadingList, "lending-circle": LendingCircle, overview: Overview }

function App() {
  const [context, setContext] = useState(null)

  useEffect(() => {
    const read = () => {{brand.pinned.extensionGlobal}}.panel.context().then(setContext)
    read()
    const stops = [
      {{brand.pinned.extensionGlobal}}.panel.onContextChange(read),
      // The agent, a search result or another panel asked to land on a record.
      {{brand.pinned.extensionGlobal}}.panel.onOpenRecord(record => setContext(current => (current ? { ...current, record } : current))),
    ]
    return () => stops.forEach(stop => stop())
  }, [])

  const View = context?.item ? VIEWS[context.item.kind] : null

  useEffect(() => {
    // With no item to show, this is the whole first render.
    if (context && !View) {{brand.pinned.extensionGlobal}}.panel.ready()
  }, [context, View])

  if (!context) return <Loading />
  if (!View) return <Nothing title="Nothing to show">This panel has no item open.</Nothing>
  // readOnly is null, or why the item can't be changed: the views then offer no editing.
  return <View key={context.item.id} item={context.item} record={context.record} locked={context.readOnly !== null} />
}

createRoot(document.getElementById("root")).render(
  <div className="h-screen overflow-hidden bg-background text-sm text-foreground">
    <App />
  </div>,
)
