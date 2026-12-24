# Building a connector

An extension reaches its data through a **connector**. You almost never write one: {{brand.name}} has a tested engine for each kind of data, and you **describe** the data in a **contract**. You write the extension's **actions**, which never touch a file. Each one returns a plan of changes, and {{brand.name}} applies the plan safely: on a copy, checked cell by cell, then swapped in. Your job is to get the contract, the actions and their examples right.

## Connect the item

Ask where the user works with this data, who else uses it and which shape they need. Own records work for data used inside {{brand.name}}. Recommend XLSX for a new spreadsheet, unless the user wants CSV. Send one `ask_user` file question per source in one group, each with the files whose names fit in `file.suggestions` (up to three, likeliest first). Explain “Read and change it” and “Only read it” with the actions this item needs. A path belongs to the item and comes from the user's answer: a suggestion they confirmed or a file they chose. Keep it out of the manifest, actions and examples. A new filename reserves the user's choice. Agree on the layout before creating the file. With the extension installed, give `data_new` a `sources` object mapping each declared source ID to its chosen path. To correct a connection on an existing item you control, use `data_set` with `sources`. {{brand.name}} uses the access and mode from the answered questions.

## 1. Pick the engine for each data source

| The data | Engine | You write | What the engine assumes |
|---|---|---|---|
| The extension's own records (notes, calls, habits…) | Records (built in) | The record kinds in the manifest's `data.recordKinds` (section 4) | Nothing: {{brand.name}} owns the format |
| An Excel workbook (`.xlsx`) the user owns | Spreadsheet | `sources/<source>.contract.json`, format `xlsx` | One list per contract, with a header row. Excel day numbers for dates |
| A CSV file | CSV | `sources/<source>.contract.json`, format `csv` | A header row. The delimiter, decimal mark and date format are settings (section 3) |
| A JSON or YAML file of records another application keeps | Records file | `sources/<source>.contract.json`, format `json` (also .jsonc) or `yaml` (also .yml); declare only the canonical format in `formats` | The records are a list somewhere in the file. Everything else in the file is kept exactly |
| A folder of Markdown notes | Markdown folder | A JSON contract mapping frontmatter and body; see [Markdown folders](markdown-folders.md) | Each note has an identifier. YAML and TOML frontmatter can coexist |
| A whole document, read but never written (`.pptx`, …) | Document | `sources/<source>.mjs`: a `parse` function and a `contract` with `summarize` and `rules`. See [document parsers](documents.md) | Read only. Every write is refused |
| Data on an MCP server | None: the server is the API | The server's read and write tools, in the manifest's `sources` | The server's own approvals apply |

One extension can use several sources, for example a sheet of contacts plus its own call records.

**For other structured text, such as TOML or XML, check whether an installed engine supports the format.** Treat them as a file that doesn't fit (below).

**If the file doesn't fit the engine,** don't work around it in your actions, and never write the file yourself. Look for a contract setting first (section 3). If none fits:
1. **Say what's unusual about the file,** in a few plain lines: what the engine can't read or write, and what {{brand.name}} would need to provide.
2. **Ask the user whether to build the part that does fit,** such as the actions that only need the columns the engine can read. Never build a partial extension without saying so.
3. **Stop** where nothing fits, and hand back as in section 9. {{brand.name}} adds a setting, a hook or a connector when it's needed.

## 2. Look at the data first

- **Look inside the file,** not only at what a spreadsheet application shows:
  - an `.xlsx`: inspect the approved file and its discovery result for cell values, formulas, links, formatting, tables, dropdowns and names;
  - a CSV: look at its bytes, for its encoding and byte-order mark, line endings, delimiter, quoting, decimal mark and date format.
- **What to look for:**
  - where the header row is, and whether a title sits above it;
  - **whether a header appears twice in the row,** such as two lists side by side that both have "Due". Name the list with `table` or `columns` (section 3). The engine refuses to guess;
  - **columns of formulas inside the list,** such as "Left" = Planned − Spent. Leave them out of the contract. The engine keeps them with their row and carries them down to a new row, as Excel does in a table;
  - **anything under the data,** such as a total, a calculation or notes (section 3);
  - **a column that picks out one row.** If there isn't one, see `identifier` below;
  - data the user keeps outside the list, such as a monthly income on a settings sheet (`values` below);
  - **sheets that look alike:** more than one sheet with the same column headings in the same order, such as *Contacts*, *Contacts (old)* and *Contacts Nov 2026*. `data_sheets` with the chosen workbook's `file` (and `header`, the row its headings are on, when a title sits above them) lists them in `lookAlike`, read only and before there is a contract: each group's `sheets`, and `latest`, the sheet whose name carries the latest date, or `null` when no name has a date or the latest can't be told. See "Look-alike sheets" below.
- **Look-alike sheets.** Never pick one yourself. Ask which sheet with one `ask_user` choice question, one option per sheet, each named exactly as in the workbook:
  - when `latest` names a sheet, set `recommended: true` on it, with the reason as its `description`, and word the question exactly: "*Contacts Nov 2026* looks like the latest. Use that one?", with that sheet's name;
  - when `latest` is `null`, ask "Which sheet should the *<extension>* use for <source>?", in the source's words, with no option recommended;
  - the chosen sheet is the contract's `sheet`. Related sheets that hold different data, such as *Contacts* and *Companies*, aren't look-alike: they are two sources of one item.
  - **A look-alike sheet added later,** such as *Contacts Dec 2026* beside *Contacts Nov 2026*: once the user refreshes, the panel offers it, and its *Discuss with the agent* sends you the item, its source, the sheet in use, the new sheet, why a switch failed if one did, and every look-alike sheet. `data_sheets` with the `item` and `source` shows the same, with the sheet waiting for an answer under `offered`. Talk it through and never switch by yourself: only once the user agrees, call `data_switch` with the item, the source and that sheet. The extension's tests run on it first; if they fail, nothing changes, the result says why, and the panel shows it. Changing the item needs control (`data_join`) when you didn't make it.
- **If the file doesn't exist yet,** the user is starting from nothing. Design the layout with them (section 3, "Starting without a file").

For a header-only template, ask what each column holds. Show a few invented contacts or other records, including a visually different row, and have the user confirm them against the intended data. For a populated file with enough rows to establish the fields, infer their meaning from those rows. Prepare invented fixtures independently without asking the user to explain established columns or approve sample rows. In both cases, confirm the identifier and where each missing field belongs. Ask about any rule the data does not establish. Use real data only in the item and its temporary test copies. Keep one example on each side of each rule boundary.

## 3. Write the contract

Start from `templates/contract.json` (Excel) or `templates/contract.csv.json` (CSV).

**For a spreadsheet:**
- `sheet`: the sheet the list is on.
- `headerRow`: the row that holds the column names, such as 3 when there's a title above.
- `table`: the Excel table the list is, such as `"Projects"`. It sets the header row and the list's columns. Use it whenever the list is a table, and always when two lists share a sheet.
- `columns`: the columns the list uses, such as `"A:E"`, when it isn't a table but shares its header row with something else.
- `end`: leave it out if the data runs to the last row. Use `"blank-row"` when anything sits under the data, such as a total or notes, so that isn't read as data. A blank row in the middle of the list then ends it, so check there's none.
- `values`: single values outside the list that actions read, such as `{ "income": { "name": "Income" } }` (a defined name) or `{ "sheet": "Settings", "cell": "B1" }`. Read with `await source.values()`. Read only.

**For a CSV:** `delimiter` (such as `";"`, detected if left out, and taken from an Excel `sep=;` first line), `decimal` (`","` for `4,80`), `dateFormat` (such as `"DD.MM.YYYY"`), and `yesno` (such as `["ja", "nein"]`, the words of every `yesno` field without `values` of its own). Dates are always `YYYY-MM-DD` in your actions, and the file's own format on disk. The file's encoding (UTF-8, UTF-16, or Windows-1252 as Excel on Windows saves it) is detected and kept; set `encoding` only when it can't be told.

**For a JSON or YAML file** (from `templates/contract.records-file.json`):
- `records`: the path to the list of records, such as `"books"`, `"library.books"`, or `""` when the file is the list.
- each field's `path` instead of `column`: a key in the record, dotted for nested values (`"publisher.name"`), or `"authors[].name"` to read a list of objects as a list of values.
- `normalize` on the identifier: `"case"` (the default) or `"digits"`, so `978-0-00-000001-1` and `9780000000011` are the same book.
- `absent`: `"omit"` (the default) leaves a key out when its value is empty, as most applications do; `"null"` writes `null`.
- `fileFields`: values outside the records, such as `{ "updated": { "path": "updated", "type": "date", "onWrite": "today" } }`, set on every write. Read them with `source.fileFields()`.
- `check`: what must hold for the file as a whole, such as `{ "path": "version", "equals": 2 }`. A file that doesn't match can't be read or written, because the other application may have changed its format.
- Keys the contract doesn't name, in every record and at the top of the file, are kept exactly, as are indentation, key order, line endings and YAML comments.

**For all of them:**
- `identifier`: the field that picks out one row, such as `email` or `sku`. It must be unique, and it never changes. Propose it, and **ask the user to confirm it**.
  - Two identifiers that differ only in case are the same row. A number identifier works.
  - **If no column picks out a row,** as in most bank exports, don't make one up from several columns. Propose adding an ID column, and ask. Adding a column changes the user's file, so it's never done without asking.
  - If people rename the thing the identifier names, such as a client, say so: renaming it in the file breaks the link to anything that refers to it.
For each needed field the source lacks, ask **“Add a column, or keep it in the extension’s own file?”** Wait for the answer before changing the spreadsheet layout. Record an agreed spreadsheet column in its contract after the column is present. For an item-owned field, keep the physical column out of the contract and record the confirmed identifier and field in `sources/<source>.side-fields.json`. For example, `{"identifier":"email","fields":{"notes":{"type":"text","meaning":"Private notes about this contact"}}}` keeps notes with the item. Reads and plans use `notes` by its usual field name. {{brand.name}} joins private values by identifier and keeps them under the workspace’s `{{brand.pinned.projectDirName}}` folder. Reuse the recorded decision for that field. A private row whose identifier disappears stays available as a problem for review.

- `fields`: one per column the extension uses, keyed by the name your actions use (lower camel case):
  - `column`: the header text exactly. Columns are found by their header, not their letter, so a column the user moves still works.
  - `type`: `text`, `number`, `date`, `choice`, `list`, or `yesno` (CSV: with `values`, such as `["ja", "nein"]`). In a spreadsheet, `yesno` is a real TRUE/FALSE cell: a column that holds the text `Yes` and `No` is a `choice` with `"allowed": ["Yes", "No"]`. A `date` is a calendar day: a column or key whose values have a time of day is `text`.
  - Rules: `required`; `allowed` (choice); `min`, `max`, `whole: true` and `decimals` (number; `decimals: 2` reads 137.6 rather than 137.60000000000002); `separator` (list, such as `", "`); `format: "email"`; `link: "mailto"` (the cell holds a link built from its value).
  - A choice whose list is in the workbook, such as a *Locations* sheet, takes it from there: `"allowedFrom": { "sheet": "Locations", "range": "A1:A50" }` (Excel only). A value the user adds to that list is allowed at once. Don't copy the list into the contract.
  - A choice typed in another case, such as `shelf a`, reads as the allowed value `Shelf A`, and is written so, in every kind of source.

**Rules the contract can't say** go in `sources/<source>.rules.mjs`, a list of `{ field, problem, test(row, { rows }) }`. A rule returns true when the row is fine. `rows` holds every source's rows, so a rule can look at another source. Use one for a rule across fields, such as "only a book that's been read has a rating", or across sources, such as "a milestone's project must be on the board", or "a tick's habit must still be there".
- A rule only reports problems. It never changes anything. It answers at once with `true` when the row is fine: an async rule, or one that throws, is reported as a problem with the rule itself.
- {{brand.name}} shows a broken rule as a row with problems, as it does for the contract, including for a value typed in another application.
- Before any write, to any source, {{brand.name}} runs every rule on the action's whole plan. So removing a habit and its ticks in one action is fine, but removing a project its milestones still need is refused. Plan both changes in the action.
- Test rows aren't held to the rules, so you can include a row that breaks one, to test how the extension shows it.
- **Guard a rule in both places when the user can break it from both:** in the action, for a clear error code, and in the hook, for values typed in another application. Test the hook on its own with a `problems` example.
- **A rule also decides what happens to a row that moves out of it.** For "only a read book has a rating", ask what happens to the rating when a book goes back to being read.

**Ask, don't guess, where the file can't tell you a rule.** For example: "Can an item have no location?", or "Is a quantity below zero allowed?". Give one example on each side of the line. Each answer is a rule in the contract, and becomes the examples on either side of it (section 6).

**Text that looks like a formula** (starting with `=`, `+`, `-` or `@`) is always stored as text: in Excel as a text cell, and in a CSV with a leading `'` that's removed again on read, so Excel never runs it. Your actions see the text exactly as given.

**Excel tables with a Total Row** keep it: new rows go above it, and it's never read as data. Total rows under a list that isn't a table still need `end: "blank-row"` (below).

**Look at what's under the data.** If a total, a calculation or notes sit under the list, the extension can't add rows there: rows are never inserted, and an add is refused with `no-room`. A new row needs a free row, with a blank row still under it, so one blank row above a total isn't enough, and blank rows only put the problem off. Tell the user, and advise them to move totals and calculations beside or above the list, or onto another sheet. A total should refer to the whole column (`SUM(D:D)`) or to an Excel table, so rows added later are counted.

**Starting without a file.** When the user has no file yet, the contract *is* the file's design. Agree the columns, their order, formats and rules, and the identifier, with the user. Then mark the source `"starts": "new-file"` in the manifest. {{brand.name}} creates the file from the contract when the item is made: a title row if `headerRow` is more than 1, the headers, and one empty row carrying each field's format (`numberFormat`, or the default for dates and `decimals`). It never replaces an existing file. Until the file exists, actions fail with the engine's `no-file`. Choose `end: "blank-row"` if the user may later add notes or totals under the list.

## 4. The extension's own records

Declare each kind in the manifest's `data.recordKinds`:

```json
"recordKinds": {
  "habit": { "fields": {
    "name":        { "type": "text", "required": true },
    "daysPerWeek": { "type": "number", "required": true, "min": 1, "max": 7, "whole": true } } },
  "tick": { "fields": {
    "habit": { "type": "text", "required": true },
    "on":    { "type": "date", "required": true } } }
}
```

- **Field types:** `text`, `markdown`, `number` (`min`, `max`, `whole`), `date`, `choice` (`allowed`), `yesno`, `list`. A field not declared for its kind is a problem.
- **The source name is the kind's name.** Put the kind in `uses` and as the plan's key: `{ plan: { tick: [{ op: 'add', fields: { habit: id, on: today } }] } }`. A record can also have a markdown `body`.
- **Read one kind at a time:** `await sources.habit.read({ kind: 'habit' })`. Without `kind` you get every kind. Each record has `id`, `fields`, `body`, `created` and `updated`, oldest first.
- **{{brand.name}} makes the id.** Users name a record by something they know, such as its name. Find it yourself, and raise `not-found` if it isn't there.
- **A record that belongs to another,** such as a tick to its habit, keeps the other's id in a field. Removing the habit removes its ticks in the same plan.

## 5. Write the actions

Start from `templates/actions.mjs` and the source/action fragment in `templates/source-actions.json`. Declare these sources and actions in the installed manifest. {{brand.name}} chooses the engine from the connected file and reads the contract relative to the installed extension.

- **An action returns `{ plan, result }` and never writes.** `plan` maps each source to its steps:
  - `{ op: 'add', fields }`
  - `{ op: 'set', id, fields }`, which changes only the fields given. Setting a field to the value it already has is fine
  - `{ op: 'remove', id }`

  A read action returns only `result`. Name rows by their identifier, never by row number, because rows move.
- **An action gets three things:** its inputs, its sources, and `{ today, now }`. Use those for "today" and "now", never `new Date()`. Examples then run the same on any day, and today is the user's day. An input's `"default": "today"` uses the same clock.
- **Read through the source,** with `await source.read()`. It gives `[{ id, fields }]`, with dates as `YYYY-MM-DD` and lists as arrays.
- **Formula results in a spreadsheet** are only reliable as last saved by Excel. Never use them to decide what to write, and don't make formula columns fields. Work out what you need from the data cells, rounding money to its decimals.
- **Inputs:** each needs a `meaning`, which is the help text. Names are lowercase words joined by `-`. Field names don't have dashes, so take inputs with quoted names: `{ sku, 'reorder-at': reorderAt }`. Types:
  - `text`, `markdown`, `yesno`, `list` (`of`), `object`;
  - `number` (`min`, `max`, `whole`);
  - `date`: a real day, `YYYY-MM-DD`;
  - `choice` (`allowed`, or `"from": "<source>.<field>"` to use the contract's or the workbook's list, so they can't disagree);
  - `record` (`in`: the source). For a file source, {{brand.name}} checks the row is there and raises `not-found`. For own records, find it yourself (section 4).
- **Anything that reads like a rule belongs in code or the schema, not in a skill.** "Quantities can't go below zero" is `min: 0` or a check in the action. "New items start on shelf A" is a `default`.
- **`uses`** lists every source the action reads or writes. A plan may only write to those.
- **`returns`** has a `type`: `record`, `records` or `nothing`. For a single record or a list, `of` names the source or record kind, and `meaning` describes the returned fields. An update returning the edited row's ID can use `{ "type": "record", "of": "notes", "meaning": "ID of the updated note" }`.
- **Errors:** `throw new ActionError('<code>', '<plain message>')`. The codes you may meet:

  | Code | From | Declare it? |
  |---|---|---|
  | `invalid-input` | {{brand.name}}'s input check, or your own check | No. {{brand.name}} checks inputs for every action |
  | `not-found` | The engine, a `record` input, or `one()` | Yes, when the user names a row |
  | `duplicate` | The engine, on an add whose identifier is there | Declare your own instead, such as `duplicate-sku`, and check it in the action for a clearer message |
  | `no-room` | The engine, on an add with something under the data | Yes, when it can happen |
  | `no-file` | The engine, when the file isn't there (yet) | Yes, for a source that starts as a new file |
  | `read-only-file`, `open-elsewhere` | The engine: the file is read-only, or open in another application (its lock file is there) | No. {{brand.name}} tells the user what to do ("Close it in Excel first") |
  | `cant-move` | The engine, on a remove that would leave something attached to a row behind: a merged cell across rows, a formula elsewhere pointing into the rows that move, values in an unheaded column beside the list | Yes, when the file can have them. Say what to do in the message |
  | `invalid-value` | The engine, for a value the file can't hold: a date that doesn't exist, NaN, text longer than Excel allows, a character XML can't carry | Usually no: check inputs so it can't happen |
  | `contract`, `check-failed`, `changed-since`, `read-only`, `invalid-plan`, `changed-outside`, `unknown-encoding` | The engines' and {{brand.name}}'s safety checks | No. They mean the file or the code is wrong, not the user's request |

  Declare in `errors` every code the user can act on, your own included. Each one then needs an example.
- **Never touch a file yourself, in any action, read actions included.** {{brand.name}} compares every source before and after the action runs, and refuses with `changed-outside` if anything changed that wasn't in the plan.
- **A plan is an object of source → a list of steps,** each with `op` `add`, `set` or `remove`. Anything else, a field the contract doesn't have, or a step for a source not in `uses` is `invalid-plan`. A misspelt field is never silently skipped.
- **An action over several sources is all or nothing.** {{brand.name}} checks every source's copy before it changes any file, and if a later step still fails, it puts back what it already changed. Plan every change the action needs, such as a habit and its ticks, in the one plan.
- **Rows with problems can be fixed by position.** A row with a duplicate or missing identifier can't be named by id. For those rows only, a step can give `row` (as `check()` reports it) instead of `id`, such as `{ op: 'remove', row: 7 }`.

## 6. Write the examples: they are the tests

Every action has `examples`, and {{brand.name}} runs each one on a fresh copy of the data.

- **Every action needs an example that succeeds, plus one for each of its errors.** The install check refuses one without both.
- **An example that succeeds must say what should happen,** in `then`. "It succeeded" isn't enough: a wrong row removed also succeeds, and a wrong total is still a total. The install check refuses a succeeding example without `then`.
  - `{ "added": { <fields> } }`: a new row or record with these fields;
  - `{ "record": "<id>", "fields": { <fields> } }`: this row now has these fields. Include one field that shouldn't have changed;
  - `{ "removed": "<id>" }`: this row is gone. Also check a row that moved up;
  - `{ "result": [ … ] }`: a read returned these, in this order. Each is an id, or an object whose values must match, such as `{ "id": "PEN-BLK", "short": 1 }`. **Check the values a read works out,** not only which rows come back;
  - `{ "value": { … } }`: a result that isn't a list, such as totals, has these values.
  - `{ "problems": [{ "id": "<id>", "field": "<field>", "problem": "<text>" }], "in": "<source>" }`: afterwards the source shows exactly these rows with problems, its rules' included. Use it to test a rule hook on its own, with a test file holding a row that breaks the rule;
  - `{ "fileFields": { … }, "in": "<source>" }`: values outside the records, such as `updated`, are these.
  - Add `"in": "<source>"` to say which source, when there are several. Numbers match exactly, so round money in the action.
- **An error example** has `"expect": "<code>"`. {{brand.name}} checks that nothing changed. Add `"help": false` to keep it out of the extension's help, where only examples of the action working are shown.
- **Examples run on a fixed day, 2026-11-25.** Date examples are written for that day.
- **When the data has too little to test with,** add made-up rows in `sources/<source>.test-rows.json`, a list of field objects. For own records, name the file after the kind, and give each row an `"id"` (and a `"body"` if it has one), so examples can name it. They're added to the copy before the examples run, after any `replace`. An example that must run without them uses `"data": "as-is"`. An example about the time before a new file exists uses `"data": "no-file"`.
  - **Every selected file is user data**, including templates, examples and files whose rows look made up. Keep its row identifiers, names, dates, quantities and other row values out of the entire installed package, including manifest examples, expected results, screenshots, sample items, sabotage code and test files. Only the structure belongs in the contract, such as headers, formats, validation rules, sheet names and the identifier column.
  - For an exact list result, build an independent fixture under `test-files/` from invented rows, and set `replace` on that example. Or give the list action a useful filter and assert only invented records supplied by `sources/<source>.test-rows.json`. For update, duplicate and error examples, use invented identifiers from the fixture or test rows. An example must still pass when the user later adds a row. Inspect the complete package for any copied row values before installing it.
- **Vary the data,** including at least one row formatted differently, such as highlighted. Mistakes that only affect formatting are otherwise invisible.
  - Put it in the middle of the list, so a change or a removal around it is tested.
  - A new row copies the look of the last row, as Excel does, so a highlighted last row is copied too.
  - Test rows can't carry formatting (they're added like any new row), so if the file has no such row, make a version with one (next point).
- **To test an edited or unusual version of the file,** make it in the extension's `test-files/` folder and use `"replace": { "<file>": "<test file>" }`. Never write to the user's file or folder.
  - Make each version from a made-up fixture, changing only the named row, cell or formula. Never use a spreadsheet library or Excel: they rewrite the whole file.
  - `moveCell` also updates formulas that refer to the moved cell. `setFormula` drops the formula's saved result, which Excel works out again.
  - When you move a total beside the list, keep it out of the header row and out of the list's columns, or it will read as a header or as data.
- **When something sits under the data,** test both sides: an add on the file as it is (`"data": "as-is"`) expects `no-room`, and the adds that succeed run on a test file with the total moved beside the list. On a file with no room, every other example that adds rows needs a test file with room, and so do the test rows.

Connect an item in {{brand.name}} to exercise the installed examples against fresh copies of its files. Read the failed example name and detail, then fix it and repeat. A `check-failed` means the write didn't do exactly what the plan said, and the detail names the cells.

Then check that the examples catch mistakes: write `sabotages.mjs` (each one a `{ name, file, find, replace }` that breaks one thing in your code) and run the examples against each deliberate defect in a disposable copy. Every sabotage should be caught. A sabotage that's missed points to an example that's missing.

## 7. Sort any guidance into its place

Everything you know about how the extension should behave goes in exactly one place:

| Is it… | It goes in |
|---|---|
| A rule code can check? | The contract, the schema (`required`, `allowed`, `min`, `default`) or the action's code |
| How the extension works? | The help: action `description`s, input `meaning`s, source `meaning`s |
| Judgment about doing the work well, the same for every item? | A skill shipped with the extension |
| For one item, or the user's own way of working? | Not the extension. Offer to keep it as a workspace skill |

When it isn't clear whether something is for every item or only one, ask the user.

## 8. The panel

- **The panel has "Refresh"**, which calls `host.actions.refresh()` to re-read every source.
- **Changes from outside {{brand.name}}** bring a notice ("*Contacts sheet* has changed. Refresh"). {{brand.name}} shows it; don't redraw on your own. Changes made through {{brand.name}}, by an action, show at once. Subscribe with `data.onChange`. A completed refresh supplies the freshly read rows in `change.sources`. Draw those rows, keeping the selected record if it still exists.
- **Formula results are shown as stored.** After a write, Excel recalculates them the next time it opens the file. Where a value must be current, such as what's left in a budget, work it out from the data cells.
- **Before a new file exists,** actions fail with `no-file`; the panel shows that there is no data yet.
- How the panel looks and behaves in each of these (where "Refresh" goes, keeping the user's place, every data source state) is in the `{{brand.pinned.skillPrefix}}design` skill's `references/extensions.md`. Read it before drawing the panel.

## 9. What to hand back

**When you built it:**
- the files you wrote;
- the examples' result: every one passing, and the sabotages caught;
- **the questions you'd ask the user,** each with the assumption you made, where you couldn't ask while building. For example: the identifier, rules the data doesn't show, and anything under the data;
- **what the user should know about their file,** such as a total that blocks new rows, or a dropdown that won't reach them.

**When you stopped:**
- what's unusual about the file, and what {{brand.name}} would need to provide for it;
- what you'd build once it does, such as the actions, their errors and the contract you'd write;
- the part that fits now, if any, as an offer for the user to accept or decline;
- the questions, with your assumptions.
