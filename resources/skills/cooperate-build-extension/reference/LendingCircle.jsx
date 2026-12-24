// A lending circle: who has which book. A loan links to a member of this circle
// (same item) and to a book in a reading list (another item).
import { useCallback, useEffect, useState } from "react"
import { Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { EXTENSION, everyRecord, useLoaded } from "./data.js"
import { Failed, Loading, MissingLink, Nothing, Refused } from "./States.jsx"

// A link into another item is stored as "<item id>/<record id>".
const linkTo = book => `${book.item.id}/${book.id}`

export function LendingCircle({ item, record, locked }) {
  const load = useCallback(async () => {
    const [loans, members, books] = await Promise.all([
      everyRecord({ item: item.id, kind: "loan" }),
      everyRecord({ item: item.id, kind: "member" }),
      // Books live in reading lists: every book of this extension in the workspace.
      everyRecord({ extension: EXTENSION, kind: "book" }),
    ])
    return { loans, members, books }
  }, [item.id])
  const { status, value, message, reload, save, problem, marked } = useLoaded(load)
  const [name, setName] = useState("")
  const [book, setBook] = useState("")
  const [member, setMember] = useState("")

  // Land on the record the panel was opened at.
  useEffect(() => {
    if (record && status === "ready") document.getElementById(record)?.scrollIntoView({ block: "center" })
  }, [record, status])

  if (status === "loading") return <Loading />
  if (status === "error") return <Failed message={message} onRetry={reload} />

  const { loans, members, books } = value
  const bookOf = loan => books.find(candidate => linkTo(candidate) === loan.fields.book)
  const memberOf = loan => members.find(candidate => candidate.id === loan.fields.member)

  const addMember = async event => {
    event.preventDefault()
    if (name.trim() === "") return
    if (await save("add", { item: item.id, kind: "member", set: { name: name.trim() } })) setName("")
  }
  const lend = async () => {
    const lent = await save("add", { item: item.id, kind: "loan", set: { book, member, lentOn: new Date().toISOString().slice(0, 10), returned: false } })
    if (lent) setBook("")
  }

  return (
    <div className="h-full overflow-auto p-3">
      <Refused message={problem} />

      {!locked && (
        <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <Select value={book} onValueChange={setBook} disabled={books.length === 0}>
            <SelectTrigger className="w-full" aria-label="Book"><SelectValue placeholder={books.length === 0 ? "No books in any reading list" : "Book"} /></SelectTrigger>
            <SelectContent>
              {books.map(candidate => <SelectItem key={linkTo(candidate)} value={linkTo(candidate)}>{candidate.fields.title}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={member} onValueChange={setMember} disabled={members.length === 0}>
            <SelectTrigger className="w-full" aria-label="Member"><SelectValue placeholder={members.length === 0 ? "Add a member first" : "Lend to"} /></SelectTrigger>
            <SelectContent>
              {members.map(candidate => <SelectItem key={candidate.id} value={candidate.id}>{candidate.fields.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={lend} disabled={!book || !member}>Lend</Button>
        </div>
      )}

      {loans.length === 0 ? (
        <Nothing title="Nothing lent yet">Pick a book and a member to record the first loan.</Nothing>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {loans.map(loan => {
            const lentBook = bookOf(loan)
            const borrower = memberOf(loan)
            return (
              <li
                key={loan.id}
                id={loan.id}
                className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2", (loan.id === record || marked.includes(loan.id)) && "ring-2 ring-ring", loan.fields.returned && "text-muted-foreground")}
              >
                <span className="min-w-0 flex-1">
                  {lentBook ? (
                    // Opens the reading list beside this panel, at the book.
                    <button type="button" className="block max-w-full truncate text-left font-medium underline-offset-4 hover:underline" onClick={() => window.{{brand.pinned.extensionGlobal}}.extension.open({ item: lentBook.item.id, record: lentBook.id })}>
                      {lentBook.fields.title}
                    </button>
                  ) : (
                    <MissingLink>Book no longer available</MissingLink>
                  )}
                  <span className="block truncate text-muted-foreground">
                    {borrower ? borrower.fields.name : <MissingLink>Member removed</MissingLink>} · {loan.fields.lentOn}
                  </span>
                </span>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={loan.fields.returned === true}
                    disabled={locked}
                    onCheckedChange={returned => save("edit", { item: item.id, record: loan.id, set: { returned: returned === true } })}
                  />
                  Returned
                </label>
              </li>
            )
          })}
        </ul>
      )}

      <h2 className="mb-1 mt-5 text-xs font-medium text-muted-foreground">Members</h2>
      {members.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
          {members.map(candidate => <li key={candidate.id} id={candidate.id} className={cn(candidate.id === record && "ring-2 ring-ring")}>{candidate.fields.name}</li>)}
        </ul>
      )}
      {!locked && (
        <form onSubmit={addMember} className="flex max-w-sm gap-2">
          <Input value={name} onChange={event => setName(event.target.value)} placeholder="Add a member" aria-label="Member name" />
          <Button type="submit" size="icon" variant="outline" aria-label="Add member"><Plus /></Button>
        </form>
      )}
    </div>
  )
}
