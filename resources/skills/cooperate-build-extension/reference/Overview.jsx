// The overview is a single kind: one item per workspace, only opened, with no
// records of its own. Everything it shows is read from the other items.
import { useCallback } from "react"
import { RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { EXTENSION, data, everyRecord, useLoaded } from "./data.js"
import { Failed, Loading, Nothing } from "./States.jsx"

export function Overview() {
  const load = useCallback(async () => {
    const [{ items }, books, loans] = await Promise.all([
      data("list", { extension: EXTENSION }),
      everyRecord({ extension: EXTENSION, kind: "book" }),
      everyRecord({ extension: EXTENSION, kind: "loan" }),
    ])
    return { items: items.filter(item => item.kind !== "overview"), books, loans }
  }, [])
  const { status, value, message, reload } = useLoaded(load)

  if (status === "loading") return <Loading />
  if (status === "error") return <Failed message={message} onRetry={reload} />

  const { items, books, loans } = value
  const count = wanted => books.filter(book => book.fields.status === wanted).length
  const figures = [
    ["To read", count("to-read")],
    ["Reading", count("reading")],
    ["Finished", count("finished")],
    ["Out on loan", loans.filter(loan => loan.fields.returned !== true).length],
  ]

  return (
    <div className="h-full overflow-auto p-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {figures.map(([label, figure]) => (
          <Card key={label} className="gap-1 py-3">
            <CardHeader className="px-3"><CardTitle className="text-xs font-normal text-muted-foreground">{label}</CardTitle></CardHeader>
            <CardContent className="px-3 text-2xl font-semibold tabular-nums">{figure}</CardContent>
          </Card>
        ))}
      </div>

      <div className="mb-1 mt-5 flex items-center justify-between">
        <h2 className="text-xs font-medium text-muted-foreground">Lists and circles</h2>
        {/* Changes in other items don't reach this panel by themselves. */}
        <Button variant="ghost" size="icon-sm" onClick={reload} aria-label="Refresh"><RefreshCw /></Button>
      </div>
      {items.length === 0 ? (
        <Nothing title="No reading lists yet">Make a reading list, or ask the agent to start one, and it shows here.</Nothing>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {items.map(item => (
            <li key={item.id}>
              <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent" onClick={() => window.{{brand.pinned.extensionGlobal}}.extension.open({ item: item.id })}>
                <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                <span className="text-muted-foreground">{item.kind === "reading-list" ? "Reading list" : "Lending circle"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
