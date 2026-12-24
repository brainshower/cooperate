# The manifest

`manifest.json` says what the extension is and declares what it keeps. `extension_add` checks it
fully and reports every problem at once. A complete example is `reference/manifest.json`.

```jsonc
{
  "id": "sticky-board",                 // lowercase letters, digits and -; also the folder name
  "name": "Sticky Board",
  "icon": "note-pencil",                // the icon the user chose: a Phosphor name in kebab-case
  "whenToUse": "Loose notes that belong together but aren't tasks yet. One board per topic.",
  "howTo": "Double-click a board to add a note. Drag notes to arrange them.",
  "panels": [ { "id": "board", "label": "Sticky Board" } ],   // exactly one panel
  "cateApi": [],                        // see "Access"
  "data": {
    "formatVersion": 1,                 // see upgrades.md
    "newItemsIn": "workspace",          // or { "folder": "notes/boards" }, from the storage question
    "sample": "sample",                 // an item folder, used for screenshots
    "itemKinds": {
      "board": { "label": "board", "plural": "boards",
                 "actions": ["new", "open", "rename", "archive", "delete"],
                 "records": ["note", "group"] }
    },
    "recordKinds": {
      "note": { "label": "note", "plural": "notes",
        "fields": {
          "color": { "meaning": "Paper color", "type": "choice", "allowed": ["yellow", "pink", "blue", "green"] },
          "x": { "meaning": "Position on the board, across", "type": "number", "required": true },
          "group": { "meaning": "The group it belongs to", "type": "link", "to": { "kind": "group", "scope": "same-item" } }
        },
        "body": { "meaning": "The note's text", "type": "markdown", "required": true } },
      "group": { "label": "group", "plural": "groups",
        "fields": { "name": { "meaning": "The group's name", "type": "text", "required": true } } }
    }
  },
  "reads":   [ { "extension": "client-tracker", "kinds": ["deal"] } ],
  "changes": [ { "extension": "client-tracker", "kinds": ["deal"] } ]
}
```

Don't write `version`: {{brand.name}} sets it and overwrites anything you put there.

## Kinds of item

`data.itemKinds` names each kind of item the extension makes. A kind name is lowercase letters,
digits and `-`. `label` and `plural` are the words the user sees in menus and dialogs ("New
board…", "This deletes the board, its 14 notes and 3 groups"), so write them in the user's words,
lowercase.

- `actions`: what the kind allows, from `new`, `open`, `rename`, `archive`, `delete`. Most kinds
  have all five; `open` is always there. Listing `delete` lets the **user** delete; agents never
  can.
- `records`: the kinds of record an item of this kind holds.
- **A single kind** exists once per workspace from install and is only opened: a dashboard, a
  calculator. Declare `"single": true` and `"actions": ["open"]`, with no `records`.

The three shapes:

| Shape | Example |
|---|---|
| One kind of item, several kinds of record | A board holds notes and groups; each note names its group |
| Several kinds of item, linked | A pipeline's deal points at a person in a contact list |
| A single kind | A dashboard that shows data from elsewhere and keeps no records |

## Kinds of record and fields

`data.recordKinds` names each kind of record. A record kind's name is lowercase letters and
digits only (it starts every record id: `note_3fa2c1`). Each has `label`, `plural`, `fields`, and
optionally `body`: the record's text, `markdown` or `text`, with a `meaning` and `required`.

A field name starts with a letter and holds letters, digits and `_`. Every field has a `meaning`
(a few words; other agents read it) and a `type`:

| Type | Holds | Extra |
|---|---|---|
| `text` | One line of text | |
| `markdown` | Formatted text | For the main text, prefer `body` |
| `number` | A number | `min`, `max` |
| `yesno` | true or false | |
| `date` | An ISO 8601 date (`2026-03-01`) | |
| `choice` | One of a fixed set | `allowed`: the values, at least one |
| `list` | Several values | `of`: `text`, `number`, `yesno` or `date` |
| `link` | Another record | `to`: see data.md |
| `file` | An attached file's name | see data.md |

`"required": true` makes a field mandatory when a record is added. The fields `id`, `kind`,
`created`, `updated` and `updatedBy` are set by {{brand.name}} on every record: don't declare
them.

Mark a record field `"interactionState": true` for saved interaction state, such as selected
elements, that agents can read but that should not prompt Release. It remains in history; edits
to other fields still prompt Release. Fields are releaseable by default.

`data.settings` declares settings an item has beyond its name and description, with the same field
shapes (no links, no files).

## Access

An extension always saves its own items. Everything else it can reach is declared, and shown to
the user on the install card as a plain sentence:

| Declared | The card says |
|---|---|
| `"cateApi": ["workspace.read"]` | Read files in your workspaces |
| `"cateApi": ["ui.notify"]` | Show notifications |
| `"cateApi": ["browser"]` | Open pages in a browser panel |
| `"cateApi": ["agent"]` | Start and talk to agents |
| `"cateApi": ["files.drop"]` | Receive files you drop on it |
| a `reads` entry | Read <records> in <Extension> |
| a `changes` entry | Change <records> in <Extension> |

Declare only what the extension uses. Other scopes are refused. Adding any entry later is more
access, so the user approves that replace. `reads` and `changes` name another extension's id and
its kinds of record; a change is also a read.

## What `extension_add` checks

- `id`, kind names, record kind names and field names have the shapes above; the id isn't the
  name of a built-in panel.
- `name` and `whenToUse` are there; `icon` is an icon name.
- Exactly one panel, with `id` and `label`.
- The panel's page exists (`index.html`, or the file `frontend` names), and so do declared skill folders,
  `data.sample` and `data.upgrade`.
- At least one kind of item; each kind's `actions` are from the five; a single kind has exactly
  `["open"]` and no records; a kind that only opens is marked single.
- Every kind in `records`, and every link's `to.kind` and `to.itemKind`, is declared.
- A `choice` has `allowed`; `min` isn't above `max`; a `list` has `of`.
- No field is named `id`, `kind`, `created`, `updated` or `updatedBy`.
- `data.upgrade` is given, and exports `upgrade`, when `formatVersion` is above 1.
- `newItemsIn` is `"workspace"` or a folder inside the workspace.
- Nothing tries to widen a rule: an action that isn't one of the five, or a field
  {{brand.name}} sets marked changeable, is refused.

A refusal looks like this; fix every problem before calling again:

```json
{ "ok": false, "code": "invalid-extension", "problems": [
  { "file": "manifest.json", "path": "data.recordKinds.note.fields.color", "message": "\"allowed\" must list at least one value" },
  { "file": "index.html", "message": "missing" } ] }
```
