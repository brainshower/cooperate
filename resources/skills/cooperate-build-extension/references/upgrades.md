# Data formats and upgrades

An item records the format it was written in (`formatVersion` in its `item.yaml`). The manifest
says which format the installed code expects (`data.formatVersion`). When the installed format is
newer, {{brand.name}} upgrades the item by calling the extension's upgrade function.

## When to raise the format version

Raise `data.formatVersion` by one **whenever stored data changes shape**, so that records written
before would no longer pass the declaration or would be shown wrongly:

- a field is renamed, removed or changes type;
- a field becomes required, or a `choice` loses a value records may hold;
- a kind of record is renamed, split or merged;
- a setting changes in any of those ways.

Adding an optional field, or a new kind of record nothing has to have, needs no new format.

A first version is format 1 and has no upgrade. From format 2 on, the manifest names the upgrade
module:

```json
"data": { "formatVersion": 2, "upgrade": "upgrade.js", … }
```

## The upgrade function

`upgrade.js` exports one function:

```js
export function upgrade(fromVersion, item) {
  // item = { settings, name, description,
  //          records: [{ id, kind, fields, body, attachments }] }
  // return the same shape, in the format fromVersion + 1
}
```

- **A plain function.** No imports, no `require`, no filesystem, no network, no timers, no
  `window`. It runs in an isolated context with nothing but the language itself, and it must
  return the item, not a promise. It has 30 seconds per item.
- **One step at a time.** It is called once per format step: an item in format 1, with format 3
  installed, is passed through `upgrade(1, item)` and then `upgrade(2, …)`. Keep every older
  step in the file for good: **ship an upgrade from every older format**, because any workspace
  may still hold old items.
- **What it is given.** `fields` holds the declared fields as stored (not `id`, `created`,
  `updated`, `updatedBy`); `body` is the record's text; `attachments` the names of its attached
  files.
- **What it returns** is checked against the new declaration, exactly like any other change.
  Every field must be declared in the new format and hold a valid value, and required fields must
  be there.
- **New records.** A record that wasn't there before may be returned with any id you make up;
  it is given a real id when saved, and same-item links that name your made-up id follow it. An
  upgrade can't invent attachments.
- **All or nothing.** If the function throws, runs out of time or returns something that fails
  the checks, the item is left exactly as it was and becomes read-only until a fixed version is
  installed. A copy of each item as it was before a successful upgrade is kept.

The reference extension's `upgrade.js` goes from format 1 (a book's place as free text, read as
yes or no) to format 2 (sections as records a book links to, a status with three values).

```js
export function upgrade(fromVersion, item) {
  if (fromVersion !== 1) return item
  const records = item.records.map(record => {
    if (record.kind !== "book") return record
    const { done, ...fields } = record.fields
    return { ...record, fields: { ...fields, status: done === true ? "finished" : "to-read" } }
  })
  return { ...item, records }
}
```

## Test it on a copy of real data before replacing

Before `extension_add` with a new format:

1. Find the user's existing items: `data_list` with the extension, in this workspace.
2. Read real data out of one or two of them (`data_show`, `data_records`, `data_read`) and write
   it, in the shape the function is given, to a file outside the workspace's data (a temporary
   folder). This is the **copy**; never run anything against the items themselves.
3. Run the function on the copy with a few lines of Node, and look at the result:

   ```js
   import { readFileSync } from "node:fs"
   import { upgrade } from "/Users/me/{{brand.pinned.homeDirName}}/apps/<id>/upgrade.js"
   const item = JSON.parse(readFileSync("/tmp/item-copy.json", "utf8"))
   console.log(JSON.stringify(upgrade(1, item), null, 2))
   ```

4. Check the result against the new declaration: every field declared, every `choice` value
   allowed, every required field present, links still pointing at records that exist, nothing
   lost.
5. Also run it on old sample data kept in the extension (the reference keeps `sample-format-1/`),
   and update `sample/` to the new format.

Only then replace. Afterwards, `data_show` on an item should report the new `formatVersion`.

## If an upgrade goes wrong

- An item whose upgrade failed is read-only, for the user and for agents, and the user is told.
  Fix `upgrade.js`, `extension_add` again, and the upgrade is tried again.
- A copy of each item from before its upgrade is kept. `data_backups` lists them and
  `data_revert` puts one back. Do that only when the user asks.
- Items written by a newer format than the one installed are left alone and shown read-only.
