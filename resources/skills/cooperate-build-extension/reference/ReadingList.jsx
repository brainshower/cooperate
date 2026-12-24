// A reading list: books grouped by section. Narrow, the list and the open book
// take turns; from 768px they sit side by side.
import { useCallback, useEffect, useState } from "react"
import { Plus } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { BookDetail } from "./BookDetail.jsx"
import { STATUS, everyRecord, useLoaded } from "./data.js"
import { Failed, Loading, MissingLink, Nothing, Refused } from "./States.jsx"

export function ReadingList({ item, record, locked }) {
  const load = useCallback(async () => {
    const [books, sections] = await Promise.all([
      everyRecord({ item: item.id, kind: "book" }),
      everyRecord({ item: item.id, kind: "section" }),
    ])
    return { books, sections }
  }, [item.id])
  const { status, value, message, reload, save, problem, marked } = useLoaded(load)
  const [selected, setSelected] = useState(record)
  const [title, setTitle] = useState("")

  // Land on the record the panel was opened at.
  useEffect(() => {
    if (record) setSelected(record)
  }, [record])

  if (status === "loading") return <Loading />
  if (status === "error") return <Failed message={message} onRetry={reload} />

  const { books, sections } = value
  const open = books.find(book => book.id === selected)
  const sectionIds = sections.map(section => section.id)
  const groups = [
    ...sections.map(section => ({ id: section.id, name: section.fields.name, books: books.filter(book => book.fields.section === section.id) })),
    { id: "none", name: null, books: books.filter(book => !sectionIds.includes(book.fields.section)) },
  ].filter(group => group.books.length > 0)

  const add = async event => {
    event.preventDefault()
    if (title.trim() === "") return
    const added = await save("add", { item: item.id, kind: "book", set: { title: title.trim(), status: "to-read" } })
    if (added) {
      setTitle("")
      setSelected(added.record.id)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <div className={cn("min-h-0 flex-1 overflow-auto p-3", open && "hidden md:block")}>
        <Refused message={problem} />
        {!locked && (
          <form onSubmit={add} className="mb-3 flex gap-2">
            <Input value={title} onChange={event => setTitle(event.target.value)} placeholder="Add a book" aria-label="Book title" />
            <Button type="submit" size="icon" aria-label="Add book"><Plus /></Button>
          </form>
        )}
        {books.length === 0 && <Nothing title="No books yet">Type a title above, or ask the agent to add what you plan to read.</Nothing>}
        {groups.map(group => (
          <section key={group.id} className="mb-4">
            {group.name && <h2 className="mb-1 text-xs font-medium text-muted-foreground">{group.name}</h2>}
            <ul className="divide-y divide-border rounded-md border border-border bg-card">
              {group.books.map(book => (
                <li key={book.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(book.id)}
                    aria-current={book.id === selected}
                    className={cn(
                      "flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-left transition-colors hover:bg-accent",
                      book.id === selected && "bg-accent",
                      marked.includes(book.id) && "ring-2 ring-ring",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{book.fields.title}</span>
                      {book.fields.author && <span className="block truncate text-muted-foreground">{book.fields.author}</span>}
                    </span>
                    {book.fields.section && !sectionIds.includes(book.fields.section) && <MissingLink>Section removed</MissingLink>}
                    <Badge variant={book.fields.status === "finished" ? "secondary" : "outline"}>{STATUS[book.fields.status]}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {open && (
        <BookDetail
          key={open.id}
          item={item}
          book={open}
          sections={sections}
          locked={locked}
          save={save}
          onClose={() => setSelected(null)}
          className="min-h-0 flex-1 overflow-auto border-border p-3 md:w-80 md:flex-none md:border-l"
        />
      )}
    </div>
  )
}
