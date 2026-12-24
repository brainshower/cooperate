// The dashboard fixture's panel: every deal of the tracker fixture in this
// workspace, each with a button that marks it won. The tracker declares no
// "won" field, so a won deal is one whose name ends in "(won)".
import { useCallback, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@/components/ui/button"

const cate = window.cooperate

function App() {
  const [deals, setDeals] = useState(null)
  const [result, setResult] = useState("")

  const load = useCallback(async () => {
    const page = await cate.data.records({ extension: "tracker-fixture", kind: "deal", limit: 200 })
    if (page && page.ok === false) { setResult(page.code); setDeals([]) } else setDeals(page.records)
  }, [])

  useEffect(() => { load().then(() => cate.panel.ready()) }, [load])

  const win = async deal => {
    const edited = await cate.data.edit({ item: deal.item.id, record: deal.id, set: { name: `${deal.fields.name} (won)` } })
    setResult(edited && edited.ok === false ? edited.code : "saved")
    await load()
  }
  // What the dashboard never declared: changing a person in the tracker.
  const renamePerson = async (item, record) => {
    const edited = await cate.data.edit({ item, record, set: { name: "Renamed by the dashboard" } })
    setResult(edited && edited.ok === false ? edited.code : "saved")
  }
  window.renamePerson = renamePerson

  return (
    <div data-panel="dashboard" data-loaded={deals !== null ? "true" : "false"} data-result={result}
      className="min-h-screen space-y-3 bg-background p-3 text-sm text-foreground">
      <ul>
        {(deals ?? []).map(deal => (
          <li key={deal.id} data-deal={deal.id} data-deal-item={deal.item.id}>
            <span data-deal-name>{deal.fields.name}</span>{" "}
            <Button data-win={deal.id} size="sm" onClick={() => win(deal)}>Mark won</Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
