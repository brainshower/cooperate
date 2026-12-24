---
name: {{brand.pinned.skillPrefix}}design
description: >-
  How an extension panel or an artifact should work and look so it feels as if it had always been
  part of {{brand.name}}: the job first, a low cognitive load, patterns people know, every state,
  plain words, and {{brand.name}}'s own tokens, type, spacing, marks and motion. Read it before the
  first sketch, keep it open while building, and come back at the screenshot check. Then read
  references/components.md for either, and references/extensions.md for an extension or
  references/artifacts.md for an artifact.
---

# Design for {{brand.name}}

What you build (an extension panel or an artifact) sits beside {{brand.name}}'s own screens, in the
same theme. It should feel as if it had always been part of {{brand.name}}: easy to use first, then
right to look at. The experience matters as much as the look: what the person sees first, how much
they must take in at once, whether every control is one they already know, and whether the words
tell them what happens.

Use this skill at three points:

1. **Before the first sketch**: sections 1 – 5 (the job, the load, the patterns, the states, the
   words).
2. **While building**: section 6 (the design system) and section 7 (the floor and its bans).
3. **In the review, after making it and before showing it**: section 9.

Then read the file for what you are making (see "Read next").

## 1. Start from the job

Before you draw anything, write down for yourself, in a few lines:

- **The job.** The one thing the person came to do or find out ("see which invoices are overdue
  and chase one", "compare three plans and pick one"). Everything on screen serves it.
- **The mode.** Nearly always **Operate** (they get a task done: trackers, boards, forms, tools,
  dashboards) or **Read** (they understand something: a report, an explainer). In Operate,
  familiar controls and scanability beat expression. In Read, structure for comprehension first.
- **The real content and its range.** None, one, the usual amount, the most it will hold, the
  longest name, the largest number. Design for the range, not for the tidy middle.
- **An inventory.** List every kind of thing in the material (each list, figure, date, note,
  caveat, source) with its count. Give each one a place:
  - **leads**: shown first, the few things the job needs now;
  - **supports**: shown, quieter;
  - **waits**: hidden one action away.
  Be strict: most detail belongs in "waits". The inventory is what the coverage check in section 9
  checks against.
- **How often they come back**, and what they look at each time. A view used many times a day
  leads with what changed or what needs doing.

Ask a design question only when its answer would change the layout, and ask it as behaviour
("Should finished books stay in the list or move to an archive?"), never as styling.

## 2. Keep the load low

People hold about four things in mind at once. Count what the person must weigh at each point and
keep it there.

- **The first screenful answers the job.** The leading content is visible without scrolling at the
  smallest size the view opens at. Nothing above it that only repeats what the frame already says.
- **One primary action per view**, one or two secondary ones beside it; the rest in a menu (`⋯`).
- **At most four visible options** at a decision point. Five to seven: group them or disclose
  progressively. Eight or more: always split.
- **Chunks of about four.** Group related fields and values (four to a group); separate the groups
  with space, not with more boxes.
- **One primary element, two or three secondary, the rest muted.** If everything weighs the same,
  nothing leads.
- **Nothing to remember from elsewhere.** What the person needs to act stays visible where they
  act: the record's name in its detail, the totals beside the list they total, the filter that is
  on.
- **Hide generously, delete nothing.** Behind one action: long descriptions, the full list behind
  the top few ("Show all 12"), secondary fields, sources and caveats, history, settings that are
  rarely changed. Use a row that expands, `collapsible`, `accordion`, `tabs`, a `sheet` or a
  `popover`. What is hidden still exists and is one action away; remove only noise (repeated
  words, decoration).
- **Keep the person's place.** Selection, scroll, filter, open detail and the tab they were on
  survive every update you make. When what they were on is gone, select its nearest neighbour and
  say so in a short line.

## 3. Use patterns people know

Use the standard pattern for the job; a person fluent in tools like this should know where
everything is without reading.

| The job | Use | Not |
|---|---|---|
| Many records, one looked at closely | **List and detail.** The list leads; selecting a row opens its detail beside it when wide, in place of it (with Back) when narrow | A modal per record |
| Records compared on the same fields | **A table**: one row per record, the identifying column first, numbers right-aligned, sortable headers | Cards, which hide the comparison |
| Records that differ in shape, or are read one by one | **A list of rows** (`item`): title, one line of detail, status or action on the right | Same-size cards of icon, heading and text |
| A few things, each with a picture or a figure | **Cards**, only when each card is a whole, self-contained thing | Cards as the page structure, or cards inside cards |
| Entering or changing a few values | **Inline editing** or a short form in a `sheet`: persistent labels, the field's error under it, the person's input kept on failure | A placeholder as the label |
| A form of more than about six fields | **Groups of fields** with a heading each; rarely used fields behind "More options" | One long column of everything |
| Finding one among many | **Search** at the top of the list, filtering as they type, with the count ("12 of 140") and a clear button | Search hidden in a menu |
| Narrowing by a few properties | **Filters** as a row of `select`s or toggles over the list; the active ones visibly on, one action to clear | Filters in a dialog |
| A few views of the same thing | **`tabs`** (at most four or five) | Several stacked sections that all show at once |
| Something that cannot be undone | **Confirm** (`alert-dialog`), naming the thing and the consequence on the message and the button ("Delete *Northwind*? Its 4 notes go too." / "Delete") | "Are you sure?" with Yes / No |
| Something that can be undone | **Do it, then offer Undo** in a short notice, instead of confirming first | A confirmation for a safe action |
| Progress of a known length | **`progress`** with what is happening ("Importing 40 of 120") | A spinner for a long known wait |
| A wait of unknown length | **`skeleton`** in the shape of what is coming; `spinner` only inside a button or a small area | A spinner in the middle of the content |
| A message the person must not miss | **`alert`** inline, where it applies | A toast that disappears |

Overlays: prefer inline editing, then a `sheet`, then a `popover`; keep `dialog` for a task that
needs the person's whole attention and `alert-dialog` for confirming what cannot be undone. Every
control has its standard behaviour: a button looks like a button, a link goes somewhere, a toggle
stays pressed.

- **No pop-ups drawn by the browser.** `alert()`, `confirm()` and `prompt()`, a native `<select>`,
  a `<datalist>` (`<input list="…">`), and `<input type="date">`, `time`, `datetime-local`, `month`,
  `week`, `color` or `file` each open a pop-up the browser draws outside the extension panel or artifact.
  On the canvas it lands away from its field, at the wrong size, and it ignores the theme. Draw
  every choice and every question inside the page instead:
  - a fixed set of choices: `Select` from `@/components/ui/select`;
  - suggestions while typing (a combobox): a `Popover` whose trigger is a `Button` showing the
    current value, holding a `Command` with `CommandInput`, `CommandList`, `CommandEmpty` and one
    `CommandItem` per choice; `onSelect` sets the value and closes the popover. When the user
    may enter a value that is not in the list, add one more `CommandItem` that shows what they
    typed ("Use “…”") whenever nothing matches exactly, and takes it as the value;
  - a date: a `Popover` holding a `Calendar` (`mode="single"`, `selected`, `onSelect`);
  - a time: `Select`s (or plain `Input`s) for the parts, checked in your own code;
  - a menu of actions: `DropdownMenu`;
  - a confirmation or a message: `alert-dialog` or an inline `alert`, as in the table above.

## 4. Every state

Design each one with realistic content; none is left to chance.

| State | What it shows |
|---|---|
| **Empty, first use** | What will be here and the first action, in one or two lines, with the action right there (`empty`). No illustration, no paragraph on value, no tour |
| **Empty, no results** | That nothing matches, and one action: clear the search or the filters |
| **Loading** | Skeletons where the content will be; the rest of the view stays usable |
| **Populated** | The usual amount, laid out for the job |
| **Long and crowded** | The longest names wrap or truncate with the full text on hover or in the detail; hundreds of rows page or show "Show all"; nothing overflows its box |
| **One** | A single record still looks intended, not like a broken list |
| **Read-only** | No editing controls at all (not disabled ones everywhere); the data reads the same |
| **Unavailable** | What is missing, in the person's terms, and the one thing that fixes it; everything else keeps working |
| **Error** | What failed, why if known, and a way to try again; the person's input is kept |
| **A refused save** | The refusal's message beside what was refused; the input stays as typed |
| **A missing link** | Where the linked thing would be, say it is gone ("Book no longer available"); never hide the row |
| **Working** | The control that started it shows it is working and cannot be pressed twice |
| **Just changed** | What changed is marked for a moment, so the person sees it happen |

Every interactive control also has hover, focus, pressed and disabled states. The shipped
components already draw them: don't remove them.

## 5. Words

- **Plain words, the person's own terms.** "Overdue", not "SLA breach"; the names they gave their
  things. Define an unavoidable term in a tooltip.
- **Name an action by what it does**: a verb and its object when it isn't obvious ("Add contact",
  "Export CSV", "Mark paid"). Never "OK", "Submit", "Yes" or "Go".
- **The same word for the same thing** everywhere, and the same verb for the same action.
- **Errors** say what failed, why when known, and what the person can do next. No internal codes as
  the message, no blame, no jokes.
- **Loading text names the real operation** ("Loading invoices…"). Success is brief or silent; the
  changed screen is the confirmation.
- **No superfluous words in the main view**: no captions that explain a control, no helper text
  under obvious fields, no heading that repeats the name the frame already shows, no "Sample" or
  "Preview" marks. A control's `aria-label` names it for screen readers without adding words on
  screen. A marker icon gets a tooltip that says what it means.
- **Sentence case** for labels, buttons and headings.
- **Call yourself “the agent”** in anything the person reads, and never type the product's name:
  word the sentence without it ("this workspace").
- **Realistic content.** Samples are what this person would enter, from what they told you, never
  lorem ipsum or "Item 1".
- Numbers, dates and currency through `Intl.NumberFormat` and `Intl.DateTimeFormat`; plurals
  written out for each count, never `item${n !== 1 ? 's' : ''}`.

## 6. {{brand.name}}'s design system

{{brand.name}}'s look is quiet and dense: a calm ground, small type, one accent, thin borders,
status carried by marks and words. Colour comes **only from the theme**. The user switches themes
at any time (light and dark built-in themes, and their own), and the frame follows at once. Never
hard-code colours, never use Tailwind's palette colours (`bg-blue-500`), never add `dark:`
variants or detect dark mode yourself, and never invent a visual world of your own.

### Colour: the theme's tokens

Inside the frame you get these variables, each with its Tailwind class. Each one is taken from one
of {{brand.name}}'s own tokens, so it means the same as on {{brand.name}}'s screens:

| Class | Variable | From {{brand.name}}'s token | Use it for |
|---|---|---|---|
| `bg-background` | `--background` | `surface-0` | The ground of the whole view |
| `text-foreground` | `--foreground` | `text-primary` | Body text, values, titles |
| `bg-card` | `--card` | `surface-1` | A raised surface: a card, a row group on the ground |
| `text-card-foreground` | `--card-foreground` | `text-primary` | Text on a card |
| `bg-popover` | `--popover` | `surface-1` | Menus and popovers |
| `text-popover-foreground` | `--popover-foreground` | `text-primary` | Text in them |
| `bg-primary` | `--primary` | `link` | The one primary action, the current or selected thing, links |
| `text-primary-foreground` | `--primary-foreground` | `text-inverse` | Text on `bg-primary` |
| `bg-secondary` | `--secondary` | `surface-3` | Secondary buttons |
| `text-secondary-foreground` | `--secondary-foreground` | `text-primary` | Text on them |
| `bg-accent` | `--accent` | `surface-3` | A hovered or selected row |
| `text-accent-foreground` | `--accent-foreground` | `text-primary` | Text on it |
| `bg-muted` | `--muted` | `surface-2` | Quiet fills: a note, a band, a skeleton, a code block |
| `text-muted-foreground` | `--muted-foreground` | `text-muted` | Secondary text: metadata, counts, hints |
| `text-destructive` | `--destructive` | `status-failed` | Failure, overdue, over budget, delete |
| `border-border` | `--border` | `border-subtle` | Dividers and card edges (the default border colour) |
| `border-input` | `--input` | `border-strong` | Field edges |
| `ring-ring` | `--ring` | `border-focus` | The focus ring |

Plus `--chart-1` … `--chart-5` (classes `bg-chart-1` …, `fill-chart-1` …), five series colours
checked against each theme's ground for contrast and colour-blind distance, and `--radius`
(0.5rem; `rounded-md`, `rounded-lg`). {{brand.name}}'s own tokens (`--surface-*`, `--text-*`,
`--status-*`, `--agent-rgb`, `--focus-blue`) are not set inside the frame: use the variables above.

- **Paired text.** On a coloured surface use its own foreground (`text-primary-foreground` on
  `bg-primary`). Never lower text contrast with opacity (`text-foreground/40`), never put
  `text-muted-foreground` on `bg-muted` or on a chart colour.
- **The accent is for meaning**: the primary action, the selection, the current item. Never
  decoration, never large fills.
- **Status without success or warning colours.** The theme has `destructive` and nothing for
  success, warning or info; don't invent greens and ambers, they break in other themes. Carry
  status with **a mark and a word** (a check and "Paid", a clock and "Due Friday") in
  `text-foreground` or `text-muted-foreground`; `text-destructive` for failure; `bg-primary` or
  `text-primary` for current and selected; `badge` variants (`default`, `secondary`, `outline`,
  `destructive`) for short labels. When a domain needs good and bad hues (gains and losses), use
  two chart colours, the same way everywhere, always with a sign, an arrow or a word.
- **Depth**: borders, not shadows. One elevation cue per element (border or shadow, not both);
  shadows only on things that float (menus, dragged things), as the components already do.

### Type

The system sans (`ui-sans-serif, system-ui`) is the only face; nothing loads from the network.
{{brand.name}}'s own screens are small and steady: 11.5px for a panel's header and list rows,
12.5 – 13px for names and rows, 14px semibold for a state's title, 12.5px muted for its line, 16px
semibold at most for a dialog's title. Nothing on its screens is larger. Inside the frame, sit
beside that with these steps:

| Role | Class |
|---|---|
| Metadata, counts, field labels, table headers | `text-xs` (12px) `text-muted-foreground` |
| Rows, body, values, controls (the components' own size) | `text-sm` (14px) |
| A group's or section's heading | `text-sm font-medium` |
| A view's one title, when the frame's name doesn't say it | `text-base font-semibold` |
| A key figure that answers the job | `text-2xl font-semibold tabular-nums`, at most a few per view |
| Running text in a reading view | `text-sm` or `text-base`, at most `max-w-prose` (about 65 characters a line) |

- Steps differ clearly in size or weight; never two sizes a pixel apart for different roles.
- `tabular-nums` on every column of numbers and every number that changes; numbers right-aligned.
- More space above a heading than below it. No uppercase eyebrow or kicker above a heading.

### Spacing and shape

Tailwind's 4px steps, used as a rhythm: tight inside a group, generous between groups.

- Inside a group: `gap-1` – `gap-2` (4 – 8px). Between groups: `gap-4` – `gap-6` (16 – 24px).
- The view's padding: `p-3` (12px; {{brand.name}}'s cards and bands use 12 – 14px) in a dense
  working view; `p-4 md:p-6` in a roomy one.
- Rows: 28 – 36px tall, as {{brand.name}}'s list rows (28px) and open-item rows (33px) are; a
  table row `h-9` with `px-2`.
- Radii from the theme: `rounded-md` for controls and rows, `rounded-lg` for cards. No pills except
  small tags.
- Group by proximity first; add a border or a card only when space alone can't separate two
  things.

### Marks and icons

- Icons from `lucide-react`, one stroke and size (16px in rows and buttons, 14px inline with
  `text-xs`), in `currentColor`. Never emoji or Unicode glyphs as icons.
- **One mark means one thing**, the same everywhere in the view: `CircleCheck` done, `Clock`
  waiting or due, `TriangleAlert` needs attention, `CircleX` failed, `Info` a note, `RefreshCw`
  re-read, `Undo2` undo, `Plus` add, `Ellipsis` more actions.
- A mark that carries status always has a word beside it. Colour alone never says anything.
- A marker icon (a trophy on the best value, a star on a top item) has a `tooltip` saying what it
  means, the same text as its `aria-label`, and a focusable wrapper (`tabIndex={0}`).
- Every icon-only button has an `aria-label` and a `tooltip`; toggles expose `aria-pressed`.

### Motion

Motion explains what changed or confirms an action; nothing moves for decoration.

- 150 – 250ms for state changes and overlays, ease-out, exits faster than entrances. No page-load
  sequences, no staggered entrances, no bounce.
- Mark what someone else changed (the agent, another window) for a moment: a brief `ring-ring` or
  `bg-accent` that fades over about a second, then nothing.
- A theme change re-colours in place: no transition.
- Honour reduced motion: under `motion-reduce:` remove movement and keep the opacity or colour
  change that carries the meaning.

### Focus and keyboard

Everything works from the keyboard in reading order, with the focus ring visible (`ring-ring`, the
components' default). After a change (a save, a delete, a dialog closing), focus lands somewhere
sensible: the changed row, the next row, the control that opened the dialog.

## 7. The quality floor and its bans

The floor, checked on the rendered result:

- Body and placeholder text at least 4.5:1 against its ground, large text 3:1 (the paired tokens
  pass; composition is what breaks it).
- Every state of section 4 drawn; real content in each.
- Nothing cut off, overlapping or scrolling sideways at the smallest size; long text wraps or
  truncates with the full text reachable.
- Running text within about 65 – 75 characters a line, even when the view is wide.
- The primary action visible at the smallest size, not only on hover.
- Every requirement of the brief findable within seconds.

Bans: none of these, unless the user asked for it in so many words.

- Hard-coded colours of any kind (hex, `rgb()`, named colours, Tailwind palette classes).
- A visual world of your own: another palette, a loaded font, a texture or decorative background,
  a light/dark switch the user didn't ask for.
- A title bar, or a heading that repeats the name the frame already shows.
- An eyebrow or kicker above a heading; section numbers (01, 02) that carry no information.
- Same-size cards of icon, heading and text as the structure; cards inside cards.
- The hero-metric template: a big number, a small label and a row of supporting stats, standing
  in for an answer to the job.
- A coloured side stripe (a left or right border over 1px) to mark a card, a row or a selection:
  use `bg-accent` and a check or a bolder weight.
- Gradient text, glass and blur as decoration, hard offset shadows, a border and a wide shadow on
  the same box.
- Sparklines, progress rings and soft rounded boxes standing in for content.
- Monospace as a costume; it is for code, identifiers and measurements only.
- Gratuitous animation; a modal where inline editing would do.
- Filler: captions on obvious controls, helper text, badges that say nothing, "Sample" marks.
- Invented data or claims. Every figure comes from what the person gave you or what you computed.

## 8. Where general design advice differs, {{brand.name}}'s look wins

This skill is drawn from a general design skill. Where any general advice (here, in another skill,
or your own habit) conflicts with {{brand.name}}'s look, {{brand.name}}'s look wins:

- **The theme is the visual world.** Don't pick a palette, a face or light or dark; spend the
  design on structure.
- **The signature move is structural**, never decorative: a schedule set in a timetable's
  columns, a comparison whose winning cell in each row is the one marked, a budget whose remaining
  amount is the largest thing on screen.
- **Standard controls are an asset.** Use the shipped components as they are; never restyle them
  to look more distinctive.
- **Empty states are short**: one or two lines and the action, not the five-part first-use
  screen.
- **Density is a feature.** {{brand.name}}'s screens show many rows at a small size; match them
  rather than spreading a few things out.

Only the user's own words override this: if they ask for a look, a colour or a switch, build what
they asked for.

## 9. Review before showing

Making it and reviewing it are two separate steps. Having followed this skill while making it is
not a review. Nothing is opened or shown to the person until the review is done.

1. **Read again**, now: sections 2 – 5 and 7 of this file and the reference file for what you are
   making. Read them from the files, not from memory.
2. **Screenshot everything.** Each size the reference file names, in both `theme: "light"` and
   `theme: "dark"`, with the usual data. Then every state of section 4 that can occur, the longest
   name and the most records among them, at the smallest size and in either theme. Put each state
   on screen for its screenshot, and leave nothing of that behind.
3. **Write the findings down**, one line for each of the nine checks below: what is wrong and
   where, or "passes" and what you saw that shows it. Look for what is wrong. A first version
   nearly always has something: a screen that says too much, two things competing to lead, a
   control that needs explaining, a state nobody drew.
4. **Fix every finding.** Where the fix is to take something out or move it one action away, do
   that rather than making it smaller.
5. **Review again** from step 2, for what changed and anything it could have affected. A round
   with no findings is what passes.

Stop after three rounds, show the best version and say plainly what is still off, unless the
reference file says it must pass first.

Judge the rendered result, not your memory of the code. Answer each of these from the images (without image input, from the screenshot's `outline`: it should list the
headings, labels and values in the order you meant them to be read):

1. **Beside {{brand.name}}'s own screens.** Would it pass as one of them, in both themes? Same calm
   ground, same small type, same one accent, thin borders, no shadows on content, status by mark
   and word. Anything louder, larger, rounder or more colourful than {{brand.name}}'s own screens
   is wrong.
2. **Squint.** Blur the detail: are the primary element, the secondary ones and the groups still
   clear, in that order?
3. **Five seconds.** Would someone who has never seen it know what it is and what to do first?
4. **The first screenful** at the smallest size holds what leads, with nothing cut off or
   scrolling sideways.
5. **The load.** Count the options at each decision point (four or fewer), the primary actions
   (one) and the things competing for attention.
6. **Every state** of section 4, with realistic data, including the longest name and the most
   records.
7. **Coverage.** Every item and fact in your inventory appears, shown or one action away; and the
   main view shows only what leads and supports. When changing an existing view, nothing it
   showed before has disappeared unless the person asked; counts on screen match the data.
8. **The floor and the bans** of section 7, including in your fixes.
9. **Words.** Every label and button names what it does; no superfluous text.

When you show it, say what a screenshot can't show (hover, dragging, typing). Keep the findings to
yourself unless the person asks.

## Read next

- For **both**: `references/components.md` (every bundled component and when to use it,
  charts, and dense data: tables, comparisons, dashboards).
- For an **extension** panel: `references/extensions.md` (the panel's sizes, the shipped
  controls and marks, "Refresh", the data source states).
- For an **artifact**: `references/artifacts.md` (the viewer and what its frame doesn't allow).

Adapted from Design Sense, derived from Impeccable by Paul Bakaus, copyright 2025, under
Apache-2.0. The licence and notice are in `resources/licenses/impeccable.txt` and
`resources/licenses/impeccable-notice.md`.
