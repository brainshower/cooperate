# What an extension keeps

## The words

- An **item** is one saved thing the extension owns: a board, a reading list. It is one folder.
- A **record** is one thing in an item: a note, a book. It is one markdown file, with its fields
  in the frontmatter and its text in the body.
- An item also has a name, a description and any **settings** the extension declared.

Items are saved in the workspace's own storage, or in the folder the user picked when the
extension was built. They are plain text, so anyone can read them; but **never read or write the
files yourself**. Every change goes through the commands, which check it against the declaration
and record who made it.

## One set of commands

The same commands work for every extension. You call them as `data_<command>` tools; the panel
calls them as `window.{{brand.pinned.extensionGlobal}}.data.<command>(args)` with the same arguments and results.

| Command | Arguments | What it does |
|---|---|---|
| `list` | `extension?`, `kind?`, `archived?` | Every item in the workspace |
| `describe` | `target` (an extension or an item) | The guide, the kinds of item and record, every field |
| `show` | `item` | One item: settings, record counts, state |
| `records` | `item`, `kind?`, `where?`; or `extension` + `kind` | Records' fields; the text shortened to one line. With `extension` and `kind`: across every item |
| `read` | `item`, `record` | One record in full: fields, links, text, attachments |
| `history` | `item`, `record?`, `since?` | Who changed what, newest first |
| `new` | `extension`, `name`, `kind?`, `description?` | Make an item. It opens beside the chat; the agent that made it controls it |
| `set` | `item`, `name?`, `description?`, `settings?` | Change an item's name, description or settings |
| `add` | `item`, `kind`, `set?`, `body?` | Add a record |
| `edit` | `item`, `record`, `set?`, `unset?`, `body?` | Change a record: only the fields named |
| `remove` | `item`, `record` | Delete one record |
| `attach` / `detach` | `item`, `record`, `file` / `attachment`, `field?` | Add a file to a record, or take it off |
| `apply` | `item`, `ops` | Several adds, edits and removes together: all or none |
| `archive` / `restore` | `item` | Put a whole item away, or bring it back |
| `sheets` | `file`, `header?`; or `item` + `source` | A workbook's sheets and which look alike, read only: one the user chose, or a connected source with the sheet it uses |
| `switch` | `item`, `source`, `sheet` | Switch a source to the look-alike sheet the user was offered, once the user agrees; the extension's tests run first |

- `set` is an object of field values; `unset` a list of field names; `where` a list of filters
  such as `"status=reading"`, `"tags~pricing"`, `"created>=2026-11-05"`.
- Lists return up to `limit` (50 by default, 200 at most) and a `nextCursor` when there is more.
- Every change returns what it changed. A refusal names the field and the reason
  (`field-invalid`: *color must be one of yellow, pink, blue, green*).
- `apply` takes `ops`: `{ "op": "add", "kind", "set", "body", "ref" }`, `{ "op": "edit",
  "record", "set", "unset", "body" }`, `{ "op": "remove", "record" }`. A later op points at an
  added record as `"$<ref>"`. An open panel updates once.
- **There is no command to delete an item or to remove an extension.** Only the user does those.

An agent changes an item it made, or one it has asked for control of (`data_join`) and the user
allowed. A panel acts as the user and needs no control.

## Links

A link field names another record.

```json
"section": { "meaning": "The section it sits in", "type": "link",
             "to": { "kind": "section", "scope": "same-item" } }
"book":    { "meaning": "The book that was lent", "type": "link",
             "to": { "kind": "book", "scope": "other-item", "itemKind": "reading-list" } }
```

- `same-item`: the value is the record's id (`section_a81b02`).
- `other-item`: the target is in an item of the kind `itemKind`. The value is
  `<item id>/<record id>` (`itm_5a17c0/book_3fa2c1`).
- The target is checked when the link is set (`link-target-missing`). `read` returns each link
  with its label, and `"missing": true` when the target has gone.
- **Nothing is deleted in a cascade.** When a target is removed, archived or deleted, the link
  breaks and stays. The panel shows it plainly as missing, where the linked thing would be.

## Attachments

A record can have files attached (an image, a PDF). They are copied into the item's folder; the
record stays text.

- Declare a `file` field when the panel shows one particular file (a cover, a photo):
  `"cover": { "meaning": "A picture of the cover", "type": "file" }`. `attach` with `field` puts
  the file's name there.
- You attach a file by its path (`file`). A panel has no files of its own, so it hands over the
  contents of a file the user dropped or picked in it:
  `{{brand.pinned.extensionGlobal}}.data.attach({ item, record, name, data })`, with `data` the file's bytes as base64. A path
  given by a panel is refused.
- The panel shows it with `{{brand.pinned.extensionGlobal}}.data.attachmentUrl({ item, record, name })`.
- A file can be 25 MB at most.

## Who made each change

Every change is logged in the item with who made it: the user, the user through another extension,
an agent by name, or {{brand.name}} itself (an upgrade). `history` reads the log, and each record
carries `updated` and `updatedBy`. The panel is told who made each change as it happens
(`{{brand.pinned.extensionGlobal}}.data.onChange`), so it can mark an agent's change.

## The sample item

`sample/` is one item folder in the current format, used by `extension_screenshot` when no item is
named. It is the one place you write item files by hand, because it is part of the extension's
source, not anyone's data.

```
sample/
  item.yaml                 kind, name, description, settings, formatVersion
  records/<kind>_<6 hex>.md one file per record
  files/<record id>/<name>  attachments
```

```yaml
# item.yaml
extension: reading-shelf
kind: reading-list
name: Pricing and positioning
description: What to read before the spring pricing review.
settings: {}
formatVersion: 2
```

```markdown
---
kind: book
id: book_8b10e4
title: Obviously Awesome
status: reading
section: section_77f3d1
created: 2026-10-28T09:06:31.000Z
updated: 2026-11-09T08:12:45.000Z
updatedBy:
  kind: user
---
Halfway through. The exercise on competitive alternatives is the part to do with the team.
```

Fill it with the same realistic content as the sketch, and keep it in step with the declaration:
when a field changes, change the sample.

## Other extensions' data

The panel reaches another extension's data with the same commands, naming that extension's items.

- Declare it in the manifest: `"reads": [{ "extension": "client-tracker", "kinds": ["deal"] }]`,
  and `"changes"` likewise for what it adds to or edits. Anything undeclared is refused
  (`not-declared`).
- A change made through the panel is recorded as the user's, made through this extension, and
  needs no control.
- **Change another extension's data only when the user does something in the panel**: a click, a
  drop, a form sent. Never in the background.
- **Never archive or delete another extension's item** (refused with `action-not-allowed`).
- When the other extension isn't installed or was removed, its commands answer
  `no-such-extension`. **Show that part as unavailable** ("Client Tracker isn't installed") and
  keep the rest working.
