<!-- Sources, adapted and changed for {{brand.name}} (2026-11-17): Anthropic's `pptx` skill (https://github.com/anthropics/skills, skills/pptx/SKILL.md, Apache License 2.0) and Matthew Blode's `presentation-creator` skill (https://github.com/mblode/agent-skills, skills/presentation-creator, MIT License). Rewritten for pptx_run and for decks read on screen; see resources/licenses/. -->

# Designing slides

How to plan a deck and lay out its slides so they read well on a screen. Read this before you plan a new deck, a big restructure or a review, and use the checklist at the end each time you render.

**The template wins.** When the deck comes from a template or an existing deck, its fonts, colours, layouts and spacing are the design. Follow them; the numbers below are for what the template leaves open and for blank decks.

## Who reads it, and how

Most decks are **read on a screen without the author talking**: sent by email or shared as a PDF, then skimmed on a laptop and forwarded. Some are also shown in a meeting. Almost none are printed.

| | Sent deck (the default) | Presented deck |
|---|---|---|
| Who reads it | Someone skimming at a desk, who may forward it | A room, with the presenter talking |
| Each slide | Stands alone: the reader can't ask you | One idea, large type; the speaker adds the rest |
| Text | 2–4 short bullets or blocks, each a complete thought in a line or two | A headline and very little else |
| Speaker notes | Not seen: the PDF has no notes. Nothing the reader needs goes only in notes | The talk track |

Ask which it is only when the user's words don't say. When it is both (sent ahead, then walked through), build the sent deck.

## Plan before you build

Before writing any script for a new deck or a big restructure:

1. **The three messages.** What must the reader remember? Everything in the deck serves one of them.
2. **The ending first.** Write the last slide's point (the ask, the decision, the next step) before the rest. A deck that doesn't know its ending wanders.
3. **The storyline.** Lead with the answer, then the support. A common shape for a proposal or a recommendation:
   - the situation and the problem, with a number that shows it matters;
   - what we recommend;
   - how it works, or the plan;
   - the evidence, the outcomes, the cost;
   - why us, or the risks and how they are handled;
   - the ask and the next steps.
4. **The slide list.** One line per slide: its point (the headline you will write), the layout you'll use, and what fills it. This is the plan you show the user.
5. **Length.** As short as the story allows. A sent proposal is usually 8–14 slides; detail the reader may want goes in an appendix at the end.
6. **Who it's from.** A real deck says who wrote it or presents it, with how to reach them: usually on the cover or the closing slide, but any slide will do. If you don't know who, ask, or keep the names the template or starting deck already has; never quietly drop them. If the deck goes out without anyone named, say so when you report.

## One message per slide

**A slide is not a page of a document.** Nobody wants to read a paragraph on a slide. Break text into short blocks, numbers, columns or steps; anything longer than two lines is a sign the slide is turning into a document.

- **The headline states the point**, as a complete claim in 4–12 words: "Technicians lose 38 minutes a day to the app", not "Current state". Read the headlines alone, in order: they should tell the whole story.
- Sentence case, no full stop at the end.
- **The body supports the headline** and says something it doesn't. Cut anything that repeats it.
- **Two points on one slide → two slides.**
- **Numbers as text,** with their unit and what they compare to ("71% first-time fix; peers 80–85%"). Spell out an acronym the first time.
- Bold the key phrase of a bullet, then explain: "**Offline first.** A third of sites have weak signal."

## Pick the layout for the job

The layout follows what the slide has to do. With a template, map each job to one of its layouts (`pptx_outline` lists them with their placeholders), and prefer cloning its example slide for that layout.

| The slide's job | Layout |
|---|---|
| Open the deck | Title layout: the deck's claim or purpose as the title, who it's for and the date beneath |
| Start a section | Section divider (in decks of 12+ slides) |
| One striking number | Big number: the number at 60–72pt, a short label under it, a line of context |
| Two to four key figures | A row of stat blocks, each a number and a label |
| Before and after, options, us and them | Two columns, same structure on each side |
| A process or a plan | Numbered steps or a timeline, left to right |
| Show the thing | Picture large (half the slide or more) with a short caption |
| A trend, a comparison of amounts | Chart (see below) |
| Exact values the reader will look up | Table, a few rows |
| The ask, next steps | Short list with owners or dates; make the ask explicit |

- **Vary layouts.** Three slides in a row with the same layout read as a list; keep it only when the section really is a list.
- **Don't default to title + bullets.** It is the weakest layout; use it when the content really is a short list.
- **Every slide has something to look at** besides text where the content allows: a number, a chart, a picture, an icon row, a diagram. Not decoration for its own sake.

## Text that fits

- Sizes, when the template doesn't set them: titles 32–40pt, body 16–20pt (never under 14pt), captions and sources 11–12pt in a muted colour. Text has to read at laptop size and when the reader zooms out.
- **When text doesn't fit, cut words or split the slide.** Don't shrink the font below the template's body size, and don't let it overflow its placeholder.
- Left-align body text. Centre only titles, big numbers and short statements.
- Keep one paragraph per bullet. Use the placeholder's own bullets (or `bullet: true` with the writer); never type a "•" character.
- Fill the layout's placeholders rather than adding text boxes, so text follows the template. When a template slide has more slots than you have content, remove the unused shapes, not just their text.

## Spacing and alignment

**Give everything room.** Cramped slides look like a document and are tiring to read. When a slide feels full, split it or cut words; never close the gaps to make things fit.

- Keep content at least 0.5" from the slide edges; where the template leaves more, keep its margin.
- At least 0.4" between the headline and the content under it.
- Between blocks (columns, stat blocks, rows of steps), a gap of at least 0.4"; pick one gap per deck and use it everywhere.
- Inside a block, separate its parts: a label, its number and its caption each get their own line with space between, not one tight stack.
- Lines of body text at 1.2× spacing or more; space between bullets or list items, not only line breaks.
- About a third of each slide stays empty. If the content needs more than that, it needs two slides.
- Line things up with the layout's placeholder edges. Shapes in a row share a top edge and a height; columns share a width.
- Titles sit in the same place, at the same size, on every slide of the same kind.

## Colour

- **Use the deck's theme colours** (`schemeColor: 'accent1'` and so on), not hex values you pick, so the slide matches the template.
- For a blank deck: one main colour for most of the visual weight, one or two supporting tones, one sharp accent. Pick them to suit the subject; don't default to blue.
- **Contrast:** body text and captions at least 4.5:1 against their background; 3:1 only for text 24pt or larger. Check the smallest text on the slide.
- Colour means something: use the accent for the one thing the reader should see first, not for decoration.

## Charts, tables and pictures

- **Prefer a chart to a table, and a table to bullets** when the content is numbers.
- Pick the chart for the question: change over time → line or column; parts of a whole → stacked bar (a pie only for 2–3 parts); comparing items → bar, sorted.
- The headline says what the chart shows ("Admin time halves after the redesign"), and the chart shows only what supports it. Label values directly where you can instead of a legend.
- Keep charts native (`addChart`), so the user can edit them in PowerPoint. Use the same fonts, sizes and colours on every chart in the deck.
- **Tables:** a few rows and columns; right-align numbers; a header row; the template's table style. More than about 8 rows → split it or move it to the appendix.
- **Pictures:** large enough to see, in the layout's picture placeholder where there is one, cropped rather than squashed. Use the user's own pictures (`readImage`); don't invent screenshots or logos.

## Things that look machine-made

Avoid:
- an accent line under every title;
- decorative bars, stripes or borders along slide edges or card edges;
- every slide a title and bullets;
- one slide heavily styled and the rest plain;
- centred paragraphs;
- paragraphs of prose: a document pasted onto a slide;
- text crammed together or to the edges, or shrunk to fit;
- leftover template text ("Click to add text", "Lorem ipsum", "[Insert …]").

## Sending it

- Offer `pptx_pdf` when the deck is done: the PDF is what most readers will open.
- Keep pictures a sensible size: a deck to be emailed should stay well under 10 MB. Prefer the user's pictures at screen resolution (about 2000 px on the long side is plenty).
- Hidden slides are left out of the PDF; use that for backup slides the user wants in the file but not in what's sent.

## Writing up a review

A review is for someone deciding what to change. Lead with what matters:

1. **The top 3–5 changes**, most impact first, each one line with its reason ("Slides 4–6 are all text: the three numbers on slide 4 would carry the problem better as big-number blocks").
2. **The story:** the current headlines in order, and a rewritten set when they don't make the case on their own.
3. **Slide by slide,** only slides with something to change:

| Slide | What's wrong | Why it matters | Fix |
|---|---|---|---|
| 4 | Title "The problem" names a topic | A skimmer gets no point from it | "Technicians lose 38 minutes a day to the app" |

Be specific: name the slide, the shape and the replacement text, not "consider improving clarity". Don't list a rule that the deck already follows.

## Checking each render

Look at every slide you changed, then ask:

- [ ] **Fit:** no text cut off, overflowing its box, or broken mid-word across lines.
- [ ] **Overlap:** nothing overlaps unless meant to; nothing runs off the slide.
- [ ] **Leftovers:** no empty placeholders showing prompt text, no template sample text.
- [ ] **Room:** nothing feels cramped. Edges at least 0.5", at least 0.4" under the headline and between blocks, one gap size, about a third of the slide empty, things aligned.
- [ ] **No paragraphs:** no block of text over two lines that could be bullets, numbers or columns.
- [ ] **Contrast:** the smallest text reads clearly against its background.
- [ ] **One message:** the headline states it; the body supports it.
- [ ] **Glance test:** someone skimming gets the point in a few seconds.
- [ ] **Consistency:** titles, fonts and chart styles match the rest of the deck.

When the deck is finished, also check the deck as a whole:

- [ ] The headlines, read alone in order, tell the story and reach the ending you wrote first.
- [ ] Layouts vary; no run of three identical ones without a reason.
- [ ] Every number has its unit and its comparison; acronyms are spelled out once.
- [ ] Nothing the reader needs is only in the speaker notes.
- [ ] Some slide names who wrote or presents the deck and how to reach them. If none does, that's a finding.
