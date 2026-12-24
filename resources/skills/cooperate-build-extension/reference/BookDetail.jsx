// One book in full: its fields, its notes and its cover. The list gives fields
// only, so the text and the attachment come from `read`.
import { useEffect, useState } from "react"
import { ArrowLeft, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { Markdown } from "@/components/markdown"
import { STATUS, data } from "./data.js"
import { MissingLink } from "./States.jsx"

const today = () => new Date().toISOString().slice(0, 10)

export function BookDetail({ item, book, sections, locked, save, onClose, className }) {
  const [notes, setNotes] = useState(null)
  const [cover, setCover] = useState(null)
  const { fields } = book

  // Read again whenever the record changes, so a change by the agent shows here too.
  useEffect(() => {
    let current = true
    data("read", { item: item.id, record: book.id })
      .then(full => current && setNotes(full.body))
      .catch(() => current && setNotes(""))
    if (fields.cover) {
      window.{{brand.pinned.extensionGlobal}}.data.attachmentUrl({ item: item.id, record: book.id, name: fields.cover }).then(url => current && setCover(url))
    } else setCover(null)
    return () => {
      current = false
    }
  }, [item.id, book.id, fields.updated, fields.cover])

  const edit = set => save("edit", { item: item.id, record: book.id, set })
  const sectionGone = fields.section && !sections.some(section => section.id === fields.section)

  return (
    <div className={className}>
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onClose} aria-label="Back to the list"><ArrowLeft /></Button>
        <h2 className="min-w-0 flex-1 truncate font-medium">{fields.title}</h2>
        {!locked && (
          <Button variant="ghost" size="icon-sm" aria-label="Remove book" onClick={() => save("remove", { item: item.id, record: book.id }).then(onClose)}>
            <Trash2 />
          </Button>
        )}
      </div>

      <div className="flex gap-3">
        {cover && <img src={cover} alt="" className="h-28 w-auto rounded-sm border border-border" />}
        <div className="min-w-0 flex-1 space-y-2">
          <Input
            key={fields.author ?? ""}
            defaultValue={fields.author ?? ""}
            placeholder="Author"
            aria-label="Author"
            disabled={locked}
            onBlur={event => event.target.value !== (fields.author ?? "") && edit({ author: event.target.value })}
          />
          <Select
            value={fields.status}
            disabled={locked}
            // Finishing a book stamps the day in the same change.
            onValueChange={status => edit(status === "finished" ? { status, finished: today() } : { status })}
          >
            <SelectTrigger className="w-full" aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(STATUS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={sectionGone ? "" : fields.section ?? "none"}
            disabled={locked}
            onValueChange={section =>
              section === "none"
                ? save("edit", { item: item.id, record: book.id, unset: ["section"] })
                : edit({ section })
            }
          >
            <SelectTrigger className="w-full" aria-label="Section"><SelectValue placeholder="Pick a section" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No section</SelectItem>
              {sections.map(section => <SelectItem key={section.id} value={section.id}>{section.fields.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {sectionGone && <MissingLink>Section removed</MissingLink>}
        </div>
      </div>

      {fields.tags?.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {fields.tags.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}
        </div>
      )}

      <div className="mt-3">
        {notes === null ? (
          <Skeleton className="h-24 w-full" />
        ) : locked ? (
          <Markdown>{notes}</Markdown>
        ) : (
          <Textarea
            key={fields.updated}
            defaultValue={notes}
            placeholder="Notes"
            aria-label="Notes"
            className="min-h-32"
            onBlur={event => event.target.value !== notes && save("edit", { item: item.id, record: book.id, body: event.target.value })}
          />
        )}
      </div>
    </div>
  )
}
