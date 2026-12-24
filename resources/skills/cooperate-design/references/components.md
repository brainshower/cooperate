# Components, charts and dense data

What applies to an extension panel and an artifact alike: both use the same kit, so read this after
`SKILL.md`, while building either one.

## Components

- `@/components/ui/<name>` — base shadcn/ui, as shadcn ships it. Don't restyle or rewrite them.
    Every component, and when to use it:
    - *Layout and structure*
      - `card`: a framed block with a title: one figure, one summary, one form
      - `separator`: a thin rule between two groups
      - `tabs`: a few views of the same thing, one shown at a time
      - `accordion`: a list of sections where most stay closed (FAQ, long details)
      - `collapsible`: one section that opens and closes
      - `scroll-area`: a fixed-height area whose content scrolls inside it
      - `resizable`: two or three panes the user can drag to resize
      - `carousel`: a row of cards or slides stepped through one at a time
      - `aspect-ratio`: a box that keeps its shape (16:9, square) as the width changes
      - `item`: one row of a list: a title, a line of description, something on the right
      - `empty`: what to show when there is nothing to list yet
      - `table`: rows and columns of data
      - `breadcrumb`: where this view sits in a hierarchy
      - `pagination`: moving between pages of a long list
    - *Showing a value or a state*
      - `badge`: a short label or status on an item
      - `avatar`: a person or team as initials in a circle
      - `kbd`: a keyboard key or shortcut
      - `alert`: a message the user must not miss, inline in the page
      - `progress`: how far along something is, as a bar
      - `spinner`: something is working and has no known length
      - `skeleton`: a grey placeholder in the shape of content that is not there yet
      - `chart`: every chart, with Recharts inside `ChartContainer`
    - *Fields and controls*
      - `button`: an action
      - `button-group`: two or more related buttons joined into one control
      - `input`: one line of text or a number
      - `textarea`: several lines of text
      - `input-group`: an input with something attached: a unit, an icon, a button
      - `label`: the name of one control
      - `field`: a control with its label, help text and error message laid out together
      - `checkbox`: one yes/no, or several of a list
      - `radio-group`: exactly one of a few choices, all visible
      - `switch`: a setting that is on or off, applied at once
      - `slider`: a number picked from a range by dragging
      - `toggle`: a button that stays pressed (bold, pinned)
      - `toggle-group`: a row of toggles: one of them, or several
      - `select`: one of a fixed list of choices, in a drop-down
      - `calendar`: picking a date or a range of dates (put it in a `popover` for a date field)
      - `command`: a list filtered by typing (put it in a `popover` for a field that suggests while typing)
    - *Things that open over the page*
      - `dialog`: a task or a form that needs the user's whole attention
      - `alert-dialog`: confirming something that cannot be undone
      - `sheet`: a panel that slides in from an edge: details, filters, an editor
      - `popover`: a small panel anchored to the control that opened it
      - `hover-card`: a preview shown while the pointer rests on something
      - `tooltip`: one line naming what a control does
      - `dropdown-menu`: a button's menu of actions
      - `context-menu`: the menu for a right-click on something
      - `menubar`: a row of menus across the top, as in a desktop app
      - `navigation-menu`: links between the parts of a larger view
    - *Conversations and files*
      - `message`: one message in a thread: who said it, the text, a footer
      - `bubble`: a chat bubble, with reactions
      - `attachment`: a file shown as a tile with its name and actions
      - `marker`: a pin or annotation attached to a spot in the content
    - *Rarely needed*
      - `direction`: right-to-left text: wrap the whole view in `DirectionProvider`
    Not available: `combobox`, `drawer`, `form`, `input-otp`, `sidebar`, `sonner`,
    `native-select`. For a combobox, put a `command` inside a `popover` (above).

## Charts

- **Pick the form for the question**: bars to compare categories, a line for change over time, a
  single number when one number is the answer, a table when people look values up. No pie with
  more than three slices; no 3D, no dual axes.
- **Colour through the chart config**: give each series `color: "var(--chart-1)"` … in the
  `ChartContainer` config and draw it with `fill="var(--color-<key>)"` or
  `stroke="var(--color-<key>)"`. One colour per meaning, the same in every chart of the view;
  in order from `--chart-1`; at most five series (group the rest as "Other").
- **Label directly** where you can (the value at the end of a bar, the series name at the end of
  a line); a legend only with more than one series. Axis ticks in `text-xs` muted, quiet or no
  gridlines, `ChartTooltip` with `ChartTooltipContent` for the exact values.
- **A headline number that moves** shows its recent history and what it is compared with
  ("+12% on last month", with an arrow and a sign, not colour alone).
- Notes under a chart carry sources and caveats only. If a note explains the design
  ("Highlighted: top score"), the design isn't saying it clearly enough: fix the design.

## Dense data: tables, comparisons, dashboards

Most extension panels and artifacts are dense: the job is to compare, look up or keep track.
Density is fine; disorder isn't.

**Tables**

- The identifying column first and kept in view when the table scrolls sideways (`sticky
  left-0 bg-background`); the header row sticky (`sticky top-0 bg-background`) when the table
  scrolls down.
- Numbers right-aligned with `tabular-nums`, units in the header ("Price, $/mo"), not in every
  cell. Text left-aligned. Missing values as "—", never blank.
- Sortable by clicking a header (`ChevronUp` or `ChevronDown` on the sorted one); the default sort
  is the one that answers the job.
- At the narrowest width (320 for an extension panel, 360 for an artifact), show the columns
  the job needs (three or four) and put the rest one action away: a row that expands, or "All
  columns" in a `sheet`. Don't shrink the text to fit.
- Long tables: the first 20 – 50 rows and "Show all 140", or `pagination`; a search over the table
  when there are more than about 20 rows.

**Comparisons**

- Options as columns (two to five), criteria as rows, so the eye reads across one criterion. More
  than five options: a table of options as rows instead.
- **Lead with what differs.** Criteria where every option is the same go behind "Show all
  criteria".
- **Mark the best value in each row** with a mark and a `tooltip` ("Lowest price"), in
  `font-medium`, never with colour alone. If there is a recommendation, it is one line at the top
  with its reason, and its column is the marked one.
- Keep the option's name in view while the reader scrolls down (a sticky header row).

**Dashboards**

- **One question per dashboard**, answered at the top: the two to four figures that answer it
  (`text-2xl font-semibold tabular-nums`, each with its label in `text-xs text-muted-foreground`
  and its comparison), in one row that wraps to two at the narrowest width.
- Then one chart per question that follows from them, then the detail table. Detail waits:
  clicking a figure or a bar filters the table below to it.
- Filters (a period, a team) in one row at the top, applying to everything, with the active value
  visible.
- No grid of same-size cards for unrelated numbers; no figure without its comparison or period.
