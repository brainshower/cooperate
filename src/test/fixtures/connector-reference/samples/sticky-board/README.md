# Q3 planning workshop

This folder is a board made with the Sticky Board extension in CoOperate. CoOperate wrote this file and rewrites it; notes added here are lost.

## What is here

- `item.yaml`: the board's name, description, settings and data format version.
- `records/`: one markdown file per record. Its kind and fields are in the YAML at the top; its text is below.
- `files/`: files attached to records, in a folder named after each record.
- `.history/`: who changed what, one line per change.

Agents and the Sticky Board panel change these files through CoOperate, which checks every change against the fields below. A change made by hand is picked up; one that breaks the rules is shown as invalid until it is corrected.

## notes (`records/note_<id>.md`)

| Field | Meaning | Type | Rules |
|---|---|---|---|
| id | The note's id | text | set by CoOperate |
| color | Paper colour; notes about the same theme share one (a board may give colours its own names: see the name-colours action). For a heading, the colour of the bar under it: use the colour of the notes it heads. "none" is for headings only: no bar, for a heading that only explains | choice | required; one of yellow, gold, orange, red, pink, purple, blue, teal, green, gray, none |
| heading | Yes: a heading, big text written on the board with no paper, never tilted, naming a column or group of notes or explaining the board. Groups nothing; about 70-100 px tall, so put its column's first note about 110 px below. Unset: a sticky note | yesno |  |
| status | What stage the note is at, when the board shows statuses: the id of one of its status set's statuses, printed as a rubber stamp on the note. The board's settings choose the set: status_set "todo" has todo, doing, blocked, done; "idea" has idea, exploring, decided, parked; "question" has open, answered. Unset means no status. Never set on a heading, and never use it for the note's theme (that is its colour) or a label (that is its tag) | text |  |
| tag | The note's tag: one of this board's tag records, shown on the tape at the top of the note. Unset: no tag (a plain strip of tape). Never on a heading. Use tag-notes to set it, and set-tags to add tags | link | a tag in this folder |
| x | Left edge on the board, in pixels. Columns are 280 px apart (16, 296, 576, 856 …); a theme with many notes can take two or three columns side by side. To lay out or tidy many notes, use the arrange action instead of setting x and y yourself | number | required; at least 0 |
| y | Top edge on the board, in pixels. A note grows to fit its text: at least 224 px tall, and one with a few bullets is often 300–450 px, so don't stack notes by a fixed step. add-notes and arrange work out heights for you; when a note still runs into the one below it, the open board moves the lower one down | number | required; at least 0 |
| z | Stacking layer; higher sits on top. A moved note gets the board's highest z + 1 | number | at least 0 |
| w | Width in pixels when resized; unset for the default 256 (one column). A heading over several columns can be wider (816 spans three) | number | at least 180 |
| h | Height in pixels when resized; unset to fit the text. Never set on a heading | number | at least 140 |
| archived | The date it was archived: an archived note or heading is off the board but kept, with its text, colour, size and place, and can be restored. Unset: on the board. Leave archived notes out when reading or arranging the board | date |  |
| created | When it was made | date | set by CoOperate |
| updated | When it last changed | date | set by CoOperate |
| updatedBy | Who last changed it | text | set by CoOperate |
| (text) | The note's text, formatted on the board. First line: a short title (for a heading, its big title; the lines after it its smaller description); then a blank line and the detail. Use the formatting: **bold** for the key phrase, *italic* for an aside or a source, __underline__ (two underscores: underline here, not bold) for a deadline or a must-do; a line starting with '* ' is a bullet. Links: [label](target) or a bare https:// address; target is a web address, a file path (from the workspace root, or full; #L40 for a line, #heading-slug for a heading) or cooperate:item/<item>/<record>, cooperate:board/<board>/<card>, cooperate:map/<map>/<node>, cooperate:artifact/<id>. Nothing else is Markdown here: # headings, numbered lists, code and tables show as typed. The writing-notes skill says how to write a good note | text |  |

## colour names (`records/colour_<id>.md`)

| Field | Meaning | Type | Rules |
|---|---|---|---|
| id | The colour name's id | text | set by CoOperate |
| color | The colour this board renames. One record per renamed colour; a colour with no record keeps its own name | choice | required; one of yellow, gold, orange, red, pink, purple, blue, teal, green, gray |
| label | This board's name for the colour, shown in the colour menus instead of the colour's own name (up to 40 characters). Change names with the name-colours action | text | required |
| created | When it was made | date | set by CoOperate |
| updated | When it last changed | date | set by CoOperate |
| updatedBy | Who last changed it | text | set by CoOperate |

## tags (`records/tag_<id>.md`)

| Field | Meaning | Type | Rules |
|---|---|---|---|
| id | The tag's id | text | set by CoOperate |
| name | The tag as it shows on the tape, up to 12 characters, unique on the board. Change tags with the set-tags and remove-tags actions | text | required |
| color | Its tape colour; tape inks are deeper than any paper colour | choice | required; one of red, orange, amber, green, teal, blue, purple, pink, gray |
| order | Its place in the tag menus, lowest first | number |  |
| created | When it was made | date | set by CoOperate |
| updated | When it last changed | date | set by CoOperate |
| updatedBy | Who last changed it | text | set by CoOperate |
