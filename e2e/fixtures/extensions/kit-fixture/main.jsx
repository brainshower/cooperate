// Everything here comes from the UI kit by its names, with no build step and
// no network. Two buttons try what an extension can't do: import a library
// outside the kit, and fetch from another host.
import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { LineChart, Line, XAxis, YAxis } from "recharts"
import { Markdown } from "@/components/markdown"
import { Mermaid } from "@/components/mermaid"

const rows = [{ month: "Jan", total: 12 }, { month: "Feb", total: 19 }, { month: "Mar", total: 7 }]

function App() {
  const [unknown, setUnknown] = useState("")
  const [reached, setReached] = useState("")
  useEffect(() => { window.cooperate.panel.ready() }, [])
  // Left uncaught on purpose, so the page's console reports it as any panel's would.
  const loadUnknown = () => {
    setUnknown("loading")
    import("./usesUnknown.jsx").then(() => setUnknown("loaded"), error => { setUnknown(`failed: ${error.message}`); throw error })
  }
  const reachOut = () => {
    setReached("loading")
    fetch("https://example.com").then(() => setReached("reached"), error => setReached(`failed: ${error.message}`))
  }
  return (
    <div data-panel="kit" data-unknown={unknown} data-reached={reached} className="min-h-screen space-y-3 bg-background p-3 text-sm text-foreground">
      <Card>
        <CardHeader><CardTitle>Kit panel</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Button data-load-unknown onClick={loadUnknown}>Load a library outside the kit</Button>
          <Button data-reach-out variant="outline" onClick={reachOut}>Fetch another host</Button>
          <Table>
            <TableHeader><TableRow><TableHead>Month</TableHead><TableHead>Total</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map(row => <TableRow key={row.month}><TableCell>{row.month}</TableCell><TableCell>{row.total}</TableCell></TableRow>)}
            </TableBody>
          </Table>
          <div data-chart>
            <LineChart width={320} height={160} data={rows}>
              <XAxis dataKey="month" /><YAxis />
              <Line dataKey="total" stroke="var(--chart-1)" isAnimationActive={false} />
            </LineChart>
          </div>
          <div data-markdown><Markdown>{"# Notes\n\n- [x] done"}</Markdown></div>
          <div data-mermaid><Mermaid chart={"graph TD; A[Start] --> B[End]"} /></div>
        </CardContent>
      </Card>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
