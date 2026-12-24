---
name: {{brand.pinned.skillPrefix}}pptx
description: Build and edit PowerPoint decks (.pptx) with {{brand.name}}'s deck tools — new decks from a template or an existing deck, edits to slides, text, tables, charts, pictures and notes, checking slides as images, reviewing a deck with recommendations, and saving a deck as a PDF to look at. Use whenever the user asks to make, change, restructure, fill in or review a presentation, deck or slides.
---

# Building and editing PowerPoint decks

You work on `.pptx` files with four tools. pptx-ts does the work; you write short scripts against it.

| Tool | Use it to |
|---|---|
| `pptx_outline` | See a deck: size, theme colours and fonts, layouts with their placeholder boxes, and each slide's layout, notes and shapes (id, name, kind, placeholder, text, position in inches). Also maps a deck PDF's pages to slides. |
| `pptx_run` | Change a deck, or create one, by running a script. |
| `pptx_render` | Look at 1–10 slides as images. |
| `pptx_pdf` | Save the deck as a PDF the user can look at in {{brand.name}}. It stays up to date as you edit. |

## The loop

1. **Outline first.** Outline the starting file or the deck you're editing. Learn its layouts, which slides use which, and the placeholders' names and boxes.
2. **Plan, and agree the plan for big requests.** For a new deck or a big restructure, read `reference/slide-design.md` first. Work out the three messages and the ending, then list the slides you intend to make: each slide's headline (its point), its layout and what fills it. Confirm the list with the user before building, unless they said to go ahead.
3. **Run a script** with `pptx_run`.
4. **Render the changed slides** (`changedSlides` in the result) with `pptx_render` and check each against the checklist at the end of `reference/slide-design.md`: text that fits, nothing overlapping, no leftover template text, spacing and alignment, contrast, one message per slide. Fix and render again. When the deck is done, run the whole-deck checks there too.
5. **Check it's done** (see "Before you say it's done"), then **report** what you did. Offer `pptx_pdf` when the user will want to look at the result.

The images are pptx-html's drawing with the fonts installed on this Mac, not PowerPoint's. Use them to judge layout. Fine spacing can differ a little from PowerPoint. **A slide that renders is not proof the deck opens in PowerPoint**: the renderer reads files PowerPoint refuses.

- **Inherited spacing doesn't show.** The images can leave out space-after that a layout's list style gives, so a list can look cramped here and be fine in PowerPoint. Read the layout's list style before adding spacing to make up for it.
- **Missing fonts.** The images use the fonts installed on this Mac. If the template's font isn't installed, the images and PowerPoint both fall back to another font (often Calibri), and text runs longer. When text looks wrong, compare the font the outline reports with what the image shows, and ask the user to install the font. For PowerPoint that means the static `.ttf` files, then quitting PowerPoint fully.

## One working copy

- Build to a new file once, then edit only that file. Don't make a new copy per round of fixes.
- Keep the full build script, in the chat or a file next to the deck, so a rebuild is one run.
- When a deck becomes unreadable, rebuild it from the starting file with that script. Don't stack patches on a broken file.

## Starting a deck

- **Never change the starting file.** A template or a deck the user names is a starting file: always make a new deck from it with `from`. Pick a new name next to it (for example `Olympus proposal.pptx`) unless the user names one.
- **From a template's layouts:** `from: "Brand/Template.potx"`. The new deck has the template's masters, layouts and theme, and no slides.
- **From a template's example slides (preferred when it has them):** `from` plus `keepSlides: true`. Clone the example slide for each layout you need, fill its placeholders, then remove the original examples. See `scripts/fill-from-examples.ts`. Clones keep the layout's look exactly.
- **A starter deck beats the template.** If a "starter" `.pptx` sits next to the template, use it as `from`.
- **The new deck is always a `.pptx`.** A deck made from a `.potx` is saved as an ordinary deck, with or without `keepSlides`, so PowerPoint opens it for editing.

## Scripts

A script is a module whose default export gets `{ deck, PptxTs, Presentation, readImage, log }`:

```ts
export default async function ({ deck, log }) {
  const title = deck.slides[0]?.placeholder('title')
  if (title) title.text = 'Q3 review'
  log(deck.slides.length)
}
```

- `deck` is a `pptx-ts/read` `Presentation`, already loaded. Saving is done for you, and parts you don't change keep their original bytes.
- `PptxTs` writes new slides; `Presentation` loads other decks (for example to `importSlide` from a slide library you read with `readImage`).
- `readImage("Brand/logo.png")` reads a file from the workspace as bytes (for pictures).
- **Await every async call.** A call you don't await that fails makes the whole run fail and nothing is written.
- **No imports or `require`:** everything comes in the argument. No file system, network or child processes.
- TypeScript types are fine. A run has 60 seconds.
- `strict` defaults to true. If validation finds an error, the result has `valid: false`, `wrote: false`, and `pptx/invalid-output`. The structured `warnings` entries identify the part, slide number and shape when known. `strict: false` permits saving despite the findings.
- Return a small JSON value if it helps you, for example the ids you created.

## Editing without breaking things

- Change text at the level you mean. `run.text` keeps a run's formatting; `paragraph.text` keeps the paragraph's level, bullet and first run's look; `shape.text` replaces all paragraphs with one.
- **Mixed formatting in a line** (a bold name, then a regular email): set `run.text` on the template's existing runs. `paragraph.text` turns the whole line into the first run's look.
- **Lists: one paragraph per item.** A `\n` doesn't start a new paragraph, so `shape.text = 'a\nb'` gives one bullet. Clone the first `a:p` once per extra item, then set each paragraph's text. See `scripts/fill-a-list.ts`.
- **Delete sample paragraphs you don't use** (a second contact line, a spare bullet) rather than blanking them. A blank paragraph still takes a line and leaves a gap.
- **Find a placeholder by its shape name** (`slide.shapeByName`), not by id, so a script works on every clone.
- Fill placeholders rather than adding text boxes, so text follows the layout.
- Use theme colours (`schemeColor = 'accent1'`) over hard-coded hex when matching the deck.
- Keep speaker notes. Write them with `slide.addNotes(text)` when asked.
- Don't rebuild a slide that only needs a text change.
- Resizing or moving a placeholder that inherits its position from the layout writes its full geometry. Set left, top, width and height together with `shape.setGeometry({ left, top, width, height })` if you need exact values.
- Reorder slides with `deck.moveSlide(fromIndex, toIndex)` or `deck.reorderSlides(order)`. Use zero-based indexes or pass a full array of current slide objects to `reorderSlides`. The default keeps slides in their original section. Pass `{ sections: 'by-position' }` as the last argument when you mean to reassign slides using the existing section boundaries.
- Positions: the read side is in EMU (914400 per inch). The writer (`PptxTs`) and the outline are in inches.
- **XML edits:** call `markDirty()` after every change, or it isn't saved. Keep `a:pPr` children in schema order: `a:lnSpc`, `a:spcBef`, `a:spcAft`, then the bullet elements. `slide.element_` is the slide root (`p:sld`), so slide attributes such as `showMasterSp` go there.
- **Risky changes to a deck that matters** (a big restructure, deleting slides): {{brand.name}} keeps no versions of files. Offer to save the result as a new file instead: `path: "… v2.pptx"`, `from` the original, `keepSlides: true`.

## Reviewing a deck

When the user asks you to review a deck, or what could be better about one:

1. **Change nothing** until the user says which recommendations to apply.
2. **Read all of it.** `pptx_outline`, then `pptx_render` every slide, 10 per call. Read the speaker notes too.
3. **Know the reader.** Sent by email, presented, or both? Take it from the request, or ask; it decides how much a slide should carry.
4. **Check it against `reference/slide-design.md`.** The story first: read the headlines alone, in order. Do they make the case and end on a clear ask? Then each slide against the render checklist, then the whole-deck checks.
5. **Report, most important first.** The 3–5 changes that matter most, then slide by slide: what's wrong, why it matters to the reader, and the exact fix. Write out the better headline when one is weak. Where the image may differ from PowerPoint (fine spacing, a font this Mac doesn't have), say so rather than calling it a fault. Keep praise to what the user should keep doing. A deck that names no author or presenter anywhere is a finding.
6. **Offer to apply** all of it or the items the user picks, by default to a new file (`… v2.pptx`, `from` the original, `keepSlides: true`). Then follow the loop.

## Designing slides

Decks are mostly read on a screen and sent by email, without you there to explain them. Rarely printed. The full guide is `reference/slide-design.md`; the essentials:

- **The template wins.** Its fonts, colours, layouts and spacing are the design; the guide's numbers fill what it leaves open.
- **One message per slide, stated in the headline** as a complete claim ("Technicians lose 38 minutes a day to the app", not "Current state"). Read alone in order, the headlines tell the story.
- **Each slide stands alone.** The reader can't ask you, and the PDF has no speaker notes: nothing they need goes only in the notes.
- **Pick the layout for the slide's job** (a big number, two columns, steps, a chart, a picture), and vary layouts. Don't make every slide a title and bullets.
- **Not a document on a slide.** No paragraphs: short blocks, big numbers, columns, steps.
- **Give everything room.** Generous margins and gaps (at least 0.4" under the headline and between blocks), about a third of the slide empty. A full slide becomes two slides.
- **Text that doesn't fit gets cut or split**, never shrunk below the template's body size, squeezed together, or left overflowing.
- **Say who it's from.** Some slide names who wrote or presents the deck and how to reach them. Don't drop names the template already has; ask when you don't know.
- **Numbers as text** with their unit and comparison; charts over tables over bullets for numbers.

## Before you say it's done

- Treat any `warnings` from `pptx_run` as a fault to fix before reporting completion. If `pptx_render` draws a deck and reports a finding, resolve the finding too.
- Render every slide you changed. You can't see PDF pages, so if you made a PDF, ask the user to page through it. Check that the PDF's pages match the deck's slides less any hidden ones. If they don't, check that the last `pptx_run` wrote (`wrote: true`); a run refused because the deck is open in PowerPoint changes nothing.
- In your closing message, ask the user to open the deck in PowerPoint once and tell you if it complains.
- For a PDF that goes to a client, recommend exporting it from PowerPoint: `pptx_pdf` is for looking at the deck.

## A PDF page the user points at

When the user pastes a PDF page reference (a PDF made by `pptx_pdf`), call `pptx_outline` with the PDF's path. It returns the deck's outline and the page → slide map. Hidden slides are left out of the PDF, so page N is not always slide N.

## Errors

| Code | What to do |
|---|---|
| `pptx/open-in-powerpoint` | The deck is open in PowerPoint, so nothing was written. Ask the user to close it there, then try again once. Don't retry in a loop. |
| `pptx/changed-on-disk` | The file changed while your script ran. Run the edit again on the current file. |
| `pptx/exists` | Pick a new name for the new deck. |
| `pptx/script-error` | Read the message; a pptx-ts code such as `layout/not-found` says what to fix. |
| `pptx/script-import`, `pptx/script-shape`, `pptx/script-syntax` | Fix the script's form (see Scripts). |
| `pptx/timeout` | Make the script do less per run. |
| `pptx/main-type-mismatch` | The script typed the deck's main part as something other than a presentation, so PowerPoint couldn't open it; nothing was written. Remove that change. |

PowerPoint has two different complaints:

**The user says PowerPoint "can't read" the deck:** run any script on it (even `export default () => {}`). The run repairs a deck whose main part was saved as a template, which older builds did with `keepSlides` from a `.potx`. If PowerPoint still can't read it, rebuild from the starting file with the full script.

**PowerPoint offers to repair the deck:** the package is invalid somewhere else. Causes seen so far: a relationship pointing at a part that isn't in the file (for example a thumbnail listed in `_rels/.rels`), and a duplicate element in `docProps/core.xml` (two `dc:title`). These usually come with the starting file. Find the broken part with `deck.opc`, fix it in the new deck (never in the starting file), and tell the user the starting file has the same fault.

If pptx-ts itself seems wrong (it throws an internal error, or writes a deck PowerPoint has to repair), tell the user what happened and what you tried. **Never file, post or send a report about it anywhere.**

## Showing a deck

Never open a deck with `{{brand.pinned.cliCommand}} editor open` or `show_target`: that launches an app and locks the file. Save it as a PDF with `pptx_pdf`; it opens in {{brand.name}}'s PDF viewer.

## Reference

`reference/slide-design.md` is the design guide: planning a deck, laying out slides that read well on screen, and the checklist for each render.

The other `reference/` files are condensed from pptx-ts's own documentation:
- `read-and-edit.md`: finding shapes, replacing text, moving, recolouring, adding text boxes and pictures, notes, raw XML.
- `build-on-a-template.md`: `fromTemplate`, layouts, `appendSlides`.
- `copy-between-decks.md`: `cloneSlide`, `importSlide(s)`, `importShape(s)`, removing slides.
- `writing-slides.md`: writing slides with `PptxTs` (text, tables, charts, notes).
- `tables.md`: tables, paging, and reading them back.
- `layout-units.md`: inches, EMU and points.

The `scripts/` files are complete scripts that run as they are:
- `fill-from-examples.ts`: a deck from a template's example slides.
- `add-slide-on-layout.ts`: a generated slide placed in a layout's boxes.
- `fill-a-list.ts`: a list in a placeholder, one paragraph per item.
| `pptx/invalid-output` | Nothing was written. Fix the specific findings and run the script again. |
| `pptx/xfrm-incomplete`, `pptx/xfrm-negative-extent` | Complete the transform using a valid frame and non-negative extents. |
| `pptx/xml-child-order`, `pptx/xml-invalid` | Put the XML children in schema order or correct the malformed XML. |
| `pptx/shape-id-duplicate`, `pptx/slide-id-duplicate` | Give each drawing or slide its own ID and keep its references consistent. |
| `pptx/relationship-unresolved`, `pptx/relationship-target-missing`, `pptx/slide-relationship-invalid` | Restore the relationship or its target, or remove the broken reference. |
| `pptx/text-body-empty` | Keep at least one paragraph in the text body. |
| `shape/inherited-geometry-unresolved` | Set all four geometry values together with `shape.setGeometry()`. |
| `shape/group-child-geometry-unresolved` | The group needs a complete child offset and child extent before you edit its frame. |
| `slide/order-not-permutation`, `slide/index-out-of-range` | Pass current slide indexes or a full permutation of the current slides. |
| `slide/section-order-conflict`, `slide/invalid-section-policy` | Keep each section's members together, or explicitly choose `{ sections: 'by-position' }` to reassign membership. |
| `relationship/id-not-string` | Pass `relationship.id` to the lookup or resolver. |
