---
name: {{brand.pinned.skillPrefix}}build-extension
description: >-
  Read this whenever the user asks you to build an extension or an app, asks for a tool or a panel
  they will keep using, or wants something to keep track of over time (notes, clients, readings,
  habits, loans: anything they will add to and come back to). Read it too when the user asks you
  to make an artifact into an extension, or to change an extension you or another agent built. In
  {{brand.name}} these are extensions: a panel you build, installed once for every workspace, that
  keeps its own data. Covers the whole loop: checking what is installed, the questions to ask, the
  proposal and its sketch, building, installing, checking it before the user sees it, the first
  item, later changes and data upgrades.
---

# Building an extension

An extension is a panel you build for the user. It is installed once and works in every workspace;
what it keeps is saved in each workspace as plain text. The user describes what they want, answers
a few questions about how it should behave, approves a sketch and an install, and then uses it.
Everything else is your job: designing, building, installing, checking and opening it.

Tools: `extension_list`, `extension_describe`, `extension_add`, `extension_screenshot`,
`extension_logs`, `extension_open`, `extension_reload`; the `data_*` tools for what an extension
keeps; `ask_user`; and the `artifact_*` tools for the sketch.

The loop, in order. Each step has its own section below.

1. Decide: an extension, or an artifact.
2. Check what is installed (`extension_list`).
3. Ask about behaviour, in one `ask_user` call.
4. Propose: a short message, the sketch, "Ready to build it?".
5. Build into `~/{{brand.pinned.homeDirName}}/apps/<id>/`.
6. Install with `extension_add`; the user approves on a card.
7. Check with `extension_screenshot` and `extension_logs`; fix; at most three rounds.
8. Make the first item with realistic sample data, then reveal it with `extension_open`.
9. Iterate: change, check, then `extension_reload`.

For an item that uses a file, follow `references/building-a-connector.md` from the initial file question through discovery, the agreed contract, made-up test data, actions and examples, panel Refresh, testing and approval. Include the identifier and where each missing field will live in the proposal. Start with that file question even when the user asks to create a new file. The panel calls each declared action through `window.{{brand.pinned.extensionGlobal}}.actions.call(action, input)`. See `references/panel.md` for the reply and Refresh handling.

**Data that belongs together is one item with several sources.** When the user describes data that goes together, such as contacts and their suppliers or projects and their milestones, build one item that declares each as a source, with actions that write across them in one plan: *Add contact* adds the contact and, when the supplier is new, the supplier too. Don't build separate items that reach into each other. A panel acts only on its own item, and an action's plan over several sources is all or nothing, with one Undo.

For a folder of notes, follow `references/markdown-folders.md` to map front matter and preserve each file. For read-only documents, use `references/documents.md` to build and test the parser.

After checking installed extensions, send the `ask_user` file question **before opening or inspecting any source file**, even when the prompt names a workbook or the workspace contains one obvious match. You may list file **names** to find what the user means. Put the full paths in the question's `file.suggestions`, up to three and likeliest first, so the user confirms one instead of finding it again; leave it out when no name fits. Word the question for what you found: "Is this the spreadsheet with your orders?" for one, "Which spreadsheet has your orders?" otherwise. A suggestion isn't an answer. Wait for the user's chosen path and access. Use that specific path for discovery. When the workbook has sheets that look alike (the same column headings in the same order), ask which sheet with a choice question naming each one, suggesting only the one whose name carries the latest date, and never pick one yourself (`references/building-a-connector.md`, "Look-alike sheets"). A project folder, an extension name, or a filename mentioned in chat does not select a file. For a new file, wait for agreement on the layout before creating it.

Reference files, beside this one. Read each when you reach its step:

- `references/manifest.md`: `manifest.json` and every rule `extension_add` checks.
- `references/panel.md`: how the panel is written, the UI kit and `window.{{brand.pinned.extensionGlobal}}`.
- `references/data.md`: items, records, fields, links, attachments and the data commands.
- `references/upgrades.md`: format versions and the upgrade function.
- `references/own-program.md`: a program of the extension's own (the manifest's `server`), only
  when the panel can't do the work: what it is given, the API's answer shape, a helper, and the
  one check it needs.
- `reference/`: a small, complete extension to copy from (see "The reference extension").

## Extension or artifact

An artifact is a one-off view. An extension is kept, keeps data and is used again.

- **The request asks for something kept and used again: build an extension.** When the user says
  "extension" or "app", asks for a tool or a panel to keep using, or wants to keep track of
  something over time, go straight into this skill's loop. Don't ask which they want: they have
  said so.
- **The request could be a one-off view: make an artifact.** Read the `{{brand.pinned.skillPrefix}}artifact` skill and
  follow it, and say in one line that it can become an extension ("If you want to keep adding to
  this, I can make it an extension").
- **Only when the request clearly points both ways**, ask one question first, through `ask_user`:
  "Something you'll keep using and adding to, or a one-off view?" Recommend the one that fits
  better.
- **Say which you are making, in your first reply**: "I'll build this as an extension you can keep
  using". A wrong guess is then corrected in one message.
- **When the user corrects you, switch.** If you made an artifact and they want an extension, the
  artifact becomes the sketch (see "Starting from an artifact"). If you started an extension and
  they want a one-off view, stop at the sketch: it stays as an artifact, and nothing is built or
  installed.

## Before you build: check what is installed

Call `extension_list` first. Each installed extension comes with its *when to use it*.

When one already does the job, don't build another. Offer to open it (`data_new` for a new item,
or `extension_open` for one that exists) or to extend it (see "Changing an extension later"), and
do what the user picks.

## Questions

Ask only what you need to understand what the user wants the extension to do.

**Walk through the work before sketching.** Name each kind of item and the kinds of record it
contains in the user's words, such as a client list that contains clients and follow-ups. For
each kind, decide how people create it, find and open it, edit it, and archive, restore or delete
it where supported. Note what is deliberately unavailable, such as editing a read-only source.
Ask about conspicuous gaps in the same question round. For example, “When a client leaves, should
you be able to archive them and keep their history?” The frame handles whole-item actions. Plan
record actions in the panel.

- **About behaviour only**: what it does, what it keeps, how it should act, how it should look.
- **One `ask_user` call** with all the questions. A vague request may need a second round; a clear
  one may need only the two questions below. There is no fixed count.
- **Recommend the best option.** Set `recommended: true` on it, and give every option a short
  `description`: what it means here, or why it is better or worse. Judge by what you observed in
  the data ("Missing on 38 orders") and by what is easiest for the user. When nothing is clearly
  better, or you can't tell, recommend none. It shows first with its tag; nothing is picked.
- **Never ask how it is built.** These are yours to decide, from this skill, and are never put to
  the user: manifests, scopes, file layout, server vs frontend, libraries. The same holds when you
  change an existing extension.

Two questions are always asked.

**Where new items are saved.** Word it exactly like this, with the extension's own word for its
items (boards, lists, trackers):

> Is there a particular place you'd like <items> saved, rather than the workspace's own storage?

Options: **No** (recommended, "You don't need to manage a folder.") and **Yes, let me pick a folder**. With No, the manifest says
`"newItemsIn": "workspace"`. With Yes, ask which folder in the workspace and declare
`"newItemsIn": { "folder": "<folder>" }`. Ask for a place, never for a mechanism.

**Which icon.** Give three or four suggestions from the icon library (Phosphor), one recommended.
Every option carries an `icon`: the Phosphor icon's name in kebab-case, such as `note-pencil`. When
every option of a question has one, the chat shows the options as icon tiles. The answer is the
option's label; the chosen option's `icon` is the manifest's `icon`.

```json
{
  "questions": [
    {
      "question": "What goes on a note?",
      "options": [
        { "label": "Text, a color and tags", "recommended": true, "description": "You said you sort notes by project." },
        { "label": "Text only", "description": "Quicker to add, harder to find later." }
      ],
      "allowOther": true
    },
    {
      "question": "Is there a particular place you'd like boards saved, rather than the workspace's own storage?",
      "options": [
        { "label": "No", "recommended": true, "description": "You don't need to manage a folder." },
        { "label": "Yes, let me pick a folder", "description": "Useful when you keep or share the files yourself." }
      ]
    },
    {
      "question": "Which icon?",
      "options": [
        { "label": "Note", "icon": "note-pencil", "recommended": true },
        { "label": "Notepad", "icon": "notepad" },
        { "label": "Pin", "icon": "push-pin" },
        { "label": "Squares", "icon": "squares-four" }
      ]
    }
  ]
}
```

## The proposal and the sketch

Read `{{brand.pinned.skillPrefix}}design` and its `references/extensions.md` before the first sketch. Propose in an ordinary message, then ask. There is no proposal card and no special tool.

1. **Make the sketch.** The sketch is an artifact: read the `{{brand.pinned.skillPrefix}}artifact` skill for how to make
   one (writing it, checking it with screenshots). On top of what that skill says:
   - **The panel's real size.** Sketch at 320, 600 and 1000 px wide. The core workflow must work
     by touch at 320 px, the minimum panel width. Follow `{{brand.pinned.skillPrefix}}design`'s
     `references/extensions.md` for what stays visible and how the layout reflows.
   - **Realistic sample content for this user.** What they would enter themselves, from what they
     told you (*Call Northwind about the renewal terms*), never placeholder text. Include long
     names and enough records to exercise scrolling when the panel has a list.
   - **Show how people act on records.** Put the primary action in the top toolbar and record
     actions on the row or detail. Show multi-select only when it serves a useful bulk action.
     Ask about selection or menus when the choice changes how the user does the work.
   - Write it with the same imports the panel will use, so the code moves into the extension
     nearly unchanged.
2. **Review it, then fix it**, before the user sees anything: reopen
   `{{brand.pinned.skillPrefix}}design` and its `references/extensions.md` and go through its review
   (section 9) on the sketch, in light and dark at all three sizes and in every state. Fix every
   finding and review again. Go on only after a round with no findings.
3. **Write the message**, two or three lines: what the extension does, what it keeps and where.
   **Say what the sketch can't show**: nothing in a sketch is saved, and it can't show the agent
   adding or arranging things; the real extension will.
4. **`artifact_open`** the sketch, so its link is in the chat and it opens beside the chat.
5. **Ask through `ask_user`**, exactly:

```json
{
  "questions": [
    {
      "question": "Ready to build it?",
      "options": [
        { "label": "Build it", "recommended": true, "description": "The sketch is what you want" },
        { "label": "Change something", "description": "Say what should be different" }
      ],
      "allowOther": true
    }
  ]
}
```

- **Build it**: go on to "Build".
- **Change something**, with what should be different: update the **same** sketch artifact in
  place, review it as in step 2, and show it with `artifact_show`. Don't make a new artifact. Then ask "Ready to build it?"
  again.

Lean toward showing a sketch: it is how the user gives feedback before anything is built. Skip it
only when there is nothing visual or behavioural to confirm. The sketch stays in the workspace's
artifacts after the extension is built; never delete it.

## Build

Keep `{{brand.pinned.skillPrefix}}design` and its `references/extensions.md` open while building.

Build into the extension's home folder, `~/{{brand.pinned.homeDirName}}/apps/<id>/`: one folder per extension, outside
any project, so it keeps working when the project moves. `<id>` is lowercase letters, digits and
`-` (`reading-shelf`).

```
~/{{brand.pinned.homeDirName}}/apps/<id>/
  manifest.json     what it is and what it declares
  index.html        the panel's page
  main.jsx …        the panel's source
  actions.mjs        actions the panel, agent and terminal can call
  skills/           optional judgment skills, reviewed with the user
  upgrade.js        only once the data format is above 1
  sample/           one item folder, used for screenshots
```

There is no build step, no `node_modules` and no network. Don't run a package manager or a bundler
in the folder.

**Follow the reference extension.** Read `reference/` before you write anything (see "The
reference extension") and keep its structure: one panel that draws the view for the open item's
kind, one small file that wraps `window.{{brand.pinned.extensionGlobal}}.data`, and shared states.

**Declare what it keeps** in `manifest.json` (`references/manifest.md`, `references/data.md`):

- the **kinds of item** (a board, a list), each with its actions (`new`, `open`, `rename`,
  `archive`, `delete`) and the kinds of record it holds; a kind that exists once and is only
  opened (a dashboard) is `"single": true` with `["open"]` and no records;
- the **kinds of record** (a note, a book) and their **fields**: for each field what it means in
  a few words, its type, whether it is required and which values are allowed;
- **links**: a field that points at another record, in the same item or in another kind of item;
- **reads** and **changes**: the other extensions' data it reads and changes, if any.

Every change is checked against this declaration, and other agents learn from it what they can
set. Declare exactly what the panel shows and saves.

**Write the action help** in the declaration: use the descriptions and examples to explain the actions, inputs, identifiers, returns and errors. The agent reads this with `extension_describe`. Put checked rules in the source contract and reusable judgment in reviewed extension skills.

Use the source that matches the user's data. A spreadsheet uses its checked workbook or CSV contract. A records file holds JSON, JSON with comments or YAML. A Markdown folder keeps one Markdown file per record. A document is read-only and supplies a parser. An extension can use its own item records alongside a connected file, or read declared tools on a configured MCP server. Ask the user to confirm the source and its access before examining external data. Actions from the panel, the agent and the terminal share the same checks and Undo.

**Write the *when to use it*** (`whenToUse`): one or two sentences saying what the extension is
for, so that any agent can tell whether it fits what it is doing ("Loose notes that belong
together but aren't tasks yet. One board per topic."). Write `howTo` too: one line telling the
user how to start, shown when the extension is ready.

**Write the panel** with the UI kit (`references/panel.md`): React, the shadcn components, Lucide,
Recharts, Markdown, Mermaid, dnd-kit and Tailwind, imported by the same names an artifact uses,
and nothing else. The panel reads and saves through `window.{{brand.pinned.extensionGlobal}}.data` only.

**When the user drags things** (onto an area, between groups, up and down a list), use dnd-kit
and read "Dragging things" in `references/panel.md` first: each thing is a record, its place is
fields of that record, and a drop is saved with one `{{brand.pinned.extensionGlobal}}.data.edit`. Write the move and reorder
logic as plain functions and test them first, in a shell, before they go into the panel.

**Logic is tested before it goes into the panel**, as the `{{brand.pinned.skillPrefix}}artifact` skill's "Logic: plain
functions, tested first" says: plain functions in a scratch module, a `node:assert` test with the
expected values written down first and the edge cases in it, run with `node` until it passes,
then the functions copied into the panel unchanged. Printing results and reading them is not a
test. When you change one later, run its test again.

**Write `sample/`**: one item folder in the current format, with the same kind of realistic
content as the sketch. Screenshots use it.

### Review extension skills

Write extension skills last. Sort each wish into one place, in this order.

1. Put a rule code can check in the contract or action schema.
2. Put instructions about how the extension works in action and input descriptions, returns, errors and examples for its help.
3. Put judgment about doing the work well in an extension skill only when it applies to every item.
4. Offer to keep a one-item wish or the user's own working style in their workspace or global skill.

Before writing, list what applies to every item and what applies only to this item or user. Have the user confirm both lists. For each extension skill add a folder with a `SKILL.md` with a name and description in frontmatter, the `for` actions, and one or more trials with a request and its expected actions. Each skill must say that it changes data only through the extension's actions.

List the skills in chat with each name, when to use it, and its rules in plain words. Open the selected skill in the editor. With several, ask which to open. When the user edits the file, take the edit into the extension, check the sorting again, and point out anything that belongs in the contract, help, or a personal skill. Do the same review whenever a skill changes in a later version.

Run each trial in a fresh dry-run chat before installation. Show the user one sample result to judge. If the user wants a change, edit the skill and repeat the trial. Recheck trials whenever their skill or its actions change.

## Install

Call `extension_add` with the folder and `notes` for the changelog. Write one to five lines, up to
160 characters each, with one major change per line. Focus on behavior, fixes, or compatibility that
the user or the next maintainer needs to know. Leave out routine implementation details and attempts
that were never installed. {{brand.name}} records the notes against the version that successfully
installs. The folder is checked first. A refusal `invalid-extension` lists every problem with its file
and place. Fix them all and call it again with notes for the revised change.

The result is one of:

- `pending`: a card is in the chat and **the user approves it there**. Stop and wait: you are told
  the outcome as a notification. Never try to answer the card yourself, never ask the user in
  words to approve, and don't call `extension_add` again while it is pending. A new extension
  always asks.
- `installed`: no approval was needed (a change in the chat that built it, with no more access).
- `unchanged`: the code is the same as what is installed.

If the user answers **Not now**, nothing is installed. Say so, keep what you built, and stop: the
card keeps its Install button for when they change their mind.

{{brand.name}} numbers versions itself and writes `version` into the manifest. Never set or change
it.

## Check before the user sees it

After the user approves, the extension is yours to check; nobody else sees it yet.

1. The tests of the panel's logic pass. If you changed a function since they last ran, run them
   again first.
2. `extension_screenshot` at **320, 600 and 1000 px** in light and dark. It renders `sample/`
   off-screen and opens nothing. Use the 320 px workflow checks in the design reference.
3. `extension_logs` for console errors, failed loads and crashes.
   With a program of its own, check that it calls the API once and reads the answer
   (`references/own-program.md`).
4. **Compare with the approved sketch**: same content, same layout, same states. Reopen `{{brand.pinned.skillPrefix}}design` and its `references/extensions.md` at the `extension_screenshot` check, and compare with the product’s own screens in light and dark.
5. Fix what is wrong, `extension_add` again with notes about the changes since the last installed
   version (in this chat it doesn't ask again unless the extension can access more), and repeat.

Stop after **three** rounds. If something is still wrong, show the best version and say plainly
what is off.

If your model does not take images, use the screenshot's `errors`, `loadFailures` and `outline`.

A screenshot cannot drag. When you show a draggable extension, ask the user in one line to try the
dragging and say what is off.

## The first item and the reveal

1. Make the first item with `data_new` (give `kind` when the extension has more than one). You
   control an item you made.
2. Fill it with **a small amount of realistic sample data written for the user's use case**: what
   they would enter themselves, from what they told you, and easy to delete. Never placeholder
   text: no "lorem ipsum", no "Sample note 1". Use `data_add`, or one `data_apply` for several
   records. Only this first item gets samples; items made later start empty.
3. Screenshot that item once (`extension_screenshot` with `item`) to see it with real data.
4. **Reveal it with `extension_open`** on the item. It opens beside the chat without taking focus.
   This first open is what makes the extension show up as installed everywhere, so call it only
   once you have checked.
5. Tell the user in a line or two what is open and how to start.

## Iterate

When the user asks for a change:

1. Read `extension_history` before editing. Walk through the affected workflow with existing
   data. Identify actions that would move or disappear and ask about any unresolved gaps.
   Then change the source in `~/{{brand.pinned.homeDirName}}/apps/<id>/`.
2. Call `extension_add` with concise notes, so the new code is installed and the changelog is updated.
3. Check with `extension_screenshot` and `extension_logs` as above, including the changed workflow
   at 320 px.
4. **Only after checking, `extension_reload`.** Open panels keep showing the version the user last
   saw until you call it; then they update in place, with their items and position kept.

Never reload unchecked code. If the change alters what is stored, see the next section first.

### Changing an extension later

In another chat, or weeks later: `extension_describe` gives the extension's `source` folder.
Change it there and follow the same steps. The user approves the replace on a card when the
extension was installed before this conversation or can now access more; the installed version
keeps running until they do.

When the user asks what changed, read `extension_history` and summarize its versioned notes. Use
`next` as `cursor` for older entries. Say when a version has no summary or predates recording.

## Data formats and upgrades

Read `references/upgrades.md` before changing what an extension stores.

- **Raise `data.formatVersion`** by one whenever stored data changes shape: a field added that
  existing records must have, a field renamed or removed, a type or allowed value changed, a kind
  split or merged.
- **Ship an upgrade from every older format.** `upgrade.js` exports `upgrade(fromVersion, item)`,
  a plain function that takes the item as data and returns it in the format `fromVersion + 1`. It
  is called once per step, so the same file handles 1 → 2, 2 → 3 and so on.
- **Test it on a copy of real data before replacing.** Read the user's existing items
  (`data_list`, `data_records`, `data_read`), run your `upgrade` on a copy of that data outside
  the workspace, and check the result against the new declaration. Never test on the items
  themselves.
- {{brand.name}} then upgrades every item in the background, in every workspace, keeping a copy of
  each as it was. An upgrade that fails leaves the item untouched and read-only; fix the upgrade
  and replace again.

## Working with other extensions' data

An extension can read, and change, what another extension keeps, through the same
`window.{{brand.pinned.extensionGlobal}}.data` commands.

- **Declare it.** `reads` lists the other extensions and kinds of record it reads; `changes` the
  ones it changes. The install card shows both, and gaining either later needs the user's
  approval. Undeclared access is refused.
- **Only when the user acts.** Change another extension's data only in direct response to
  something the user does in the panel (a click, a drop, a form sent). Never in the background:
  not on load, not on a timer, not in reaction to other data changing.
- **Never archive or delete another extension's item.** The user does that in that extension's
  own panel.
- **Show a missing link plainly.** When a linked record was archived or deleted, say so where the
  link would be ("Book no longer available"). Never hide the row, and never delete anything
  because its target went.
- **Show an unavailable source plainly.** When the other extension was removed or isn't installed
  (`no-such-extension`), show that part as unavailable and keep the rest of the panel working.

## Never do these

- **Never edit `settings.json`** (`extensionSideloadPaths`, `enabledExtensions`) **or any registry
  file to install an extension.** `extension_add` is the only way.
- **Never write item files directly.** Items, records and attachments change only through the
  commands (`data_*` for you, `window.{{brand.pinned.extensionGlobal}}.data` for the panel), so every change is checked and
  recorded. This holds for sample data too.
- **Never delete an item, and never remove an extension.** There is no command for either; only
  the user does them. If one should go, say so and tell the user where: Delete… in the item's ⋯
  menu, Remove in Settings → Extensions. You may archive an item you control.
- **Never answer an approval.** Install, replace and control requests are the user's.
- **Never ask the user how to build it** (see "Questions").
- **Never call the network** from an extension's code. Anything from outside comes through a
  browser panel or the agent.

## Starting from an artifact

When the user asks you to make an artifact an extension ("make this an extension"), the artifact
is the approved sketch.

1. Find it with `artifact_list`.
2. Read its file, and its data block: the data block shows what the extension has to keep.
3. Map the data block to kinds of record and fields: each list of things becomes a kind of
   record, each property a field with its type and allowed values. An object keyed by id becomes
   a kind of record the same way a list does: each entry is one record, and its place fields
   (`x` and `y`, `group`, `order`) become the record's fields ("Dragging things" in
   `references/panel.md`). If the artifact has no data block, propose the format from what it
   shows.
4. Walk through the item and record actions as in “Questions.” Ask only what the artifact
   doesn't answer. Ask at least the storage question and the icon question, in one `ask_user` call.
5. **Skip the sketch approval**: don't make a new sketch and don't ask "Ready to build it?". Say
   in a line or two what the extension will keep and where, and go to "Build".
6. Move what the artifact held into the first item as its data, instead of sample data.

The artifact stays where it is. Never delete it.

## The reference extension

`reference/`, beside this file, is a small, complete extension: **Reading Shelf**. Once this skill
is seeded it is in the workspace at
`{{brand.pinned.projectDirName}}/{{brand.pinned.agentDirName}}/skills/{{brand.pinned.skillPrefix}}build-extension/reference/`. Read it before your first build and
copy its patterns; don't copy its subject.

It covers the three shapes an extension can take:

- two kinds of item with all five actions: a *reading list* (books and sections) and a *lending
  circle* (loans and members);
- a link within the same item (a book's section, a loan's member) and a link into another kind of
  item (a loan's book, in a reading list);
- a single kind with no records (the *overview*).

| File | What to take from it |
|---|---|
| `manifest.json` | A declaration that passes every check: kinds, fields of each type, both links, a file field, the single kind |
| `index.html`, `main.jsx` | The page, and one panel drawing the right view for the open item's kind |
| `data.js` | Wrapping `window.{{brand.pinned.extensionGlobal}}.data`: refusals, paging, live updates, marking the agent's changes, calling `ready` |
| `States.jsx` | Loading, error, empty, a refused save, a missing link |
| `ReadingList.jsx`, `BookDetail.jsx` | A list and a detail that reflow from 320 to wide; landing on a record; read-only |
| `LendingCircle.jsx` | Links into another item, shown as missing when the target is gone; opening another item beside the panel |
| `Overview.jsx` | A single kind that reads across items |
| `actions.mjs` | The declared action implementations |
| `upgrade.js`, `sample-format-1/` | An upgrade from format 1 to 2, and old data to test it on |
| `sample/` | An item folder in the current format, with realistic content |
