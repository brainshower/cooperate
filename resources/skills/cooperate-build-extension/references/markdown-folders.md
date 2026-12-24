# Markdown folders

Inspect the selected notes for an identifier, frontmatter keys and body text. One folder can contain both YAML frontmatter between `---` delimiters and TOML frontmatter between `+++` delimiters. The host handles both, including comments and unrelated keys. Give the item a folder question.

Declare the source in the manifest under `sources`:

```json
{
  "notes": {
    "kind": "markdown-folder",
    "title": "Notes folder",
    "meaning": "The journal entries the user reads and edits.",
    "access": "read-write",
    "contract": "sources/notes.contract.json"
  }
}
```

Copy [the Markdown contract](templates/contract.markdown-folder.json) and adapt the keys to the chosen notes. Each file provides a row with an `id` and `fields`. The contract's `body` names the field containing the Markdown text after the frontmatter. Keep its whitespace and line endings when displaying or passing it through. To list notes return `{ result: await notes.read() }`. To edit the title return `{ plan: { notes: [{ op: 'set', id: row.id, fields: { title } }] }, result: { id: row.id } }`. A body edit uses the same plan with `fields: { body }`. Use the identifier from the read row. Leave file naming and writes to the engine.

Give each action examples using invented notes. For independent tests, put two ordinary Markdown files in `test-files/journal/`, one with YAML and one with TOML. Set `"replace": { "notes": "test-files/journal" }` and `"data": "as-is"` on the example. A title edit can check `"then": [{ "in": "notes", "record": "sample-2", "fields": { "title": "New title" } }]`. For a body edit assert the complete expected body in `fields.body`. Alternatively, `sources/notes.test-rows.json` can hold an array of flat field objects to add to the disposable copy before the example. Choose new IDs so these additions never collide with the user's notes.
