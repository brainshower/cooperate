# Artifacts

What applies only to an artifact. Read it after `SKILL.md`, before you write the file, and again
at the `artifact_screenshot` check. How to create, fill, check and open an artifact is in the
`{{brand.pinned.skillPrefix}}artifact` skill; this file is how it should work and look.

## The viewer and its frame

An artifact is one file shown in a viewer beside the chat, in an isolated frame.

- **The viewer shows the artifact's label** in its tab and header. Don't draw it again as a
  heading or a title bar: start with the content (the answer, the key figure, the table), or with
  a heading that says something the label doesn't.
- **Add your own padding** (e.g. `p-4 md:p-6`); the viewer adds none.
- **Responsive.** The viewer can be as narrow as a phone in portrait (360px) or wide. Lay out
  for one column first and add columns with `sm:`, `md:`, `lg:` (e.g. `grid gap-4
  md:grid-cols-3`). Let wide tables scroll inside their own container. Nothing may be clipped or
  overlap at 360px or at 1200px.
- **Usable by touch.** An artifact may be opened on a phone or tablet. Everything it offers works
  by tap: controls large enough to tap and visible without hover, and nothing reachable only by
  right-click, double-click or a keyboard shortcut.
- **Theme colours only.** Never hard-code colours. Use Tailwind theme classes (`bg-background`,
  `text-foreground`, `bg-card`, `text-muted-foreground`, `border`, `bg-primary`,
  `text-primary-foreground`, `bg-muted`, `text-destructive`) or the CSS variables
  (`var(--chart-1)` … `var(--chart-5)` for series). The artifact then follows every theme the user picks.
  `SKILL.md` has every variable and what it is for.
- The theme follows {{brand.name}}, so don't add a light/dark switch unless the user asks for one.

What the frame doesn't allow:

- **No network, in any form.** `fetch`, `WebSocket`, remote images and WebRTC (`RTCPeerConnection`)
  are all blocked, and an `<iframe>` is removed as soon as it is added. A screenshot lists each
  blocked attempt in `loadFailures`. So: no web fonts, no remote images, no maps or embeds; every
  picture is drawn (Lucide, Mermaid, Recharts, your own SVG) and every figure is in the file.
- **No pop-ups drawn by the browser** (`SKILL.md` has the rule and what to draw instead). In an
  HTML artifact there are no components: build the list from your own elements, shown under the
  field while it has focus.
- **HTML artifacts** get Tailwind and the theme variables but not the React components. Put
  scripts inline. Draw controls from plain elements with the theme classes (`rounded-md border
  border-input bg-background px-2 h-9 text-sm` for a field, `bg-primary text-primary-foreground`
  for the primary button), so they look like the components.
- **Nothing is saved** but the data block: view state (the open tab, a sort) resets when the
  artifact reopens, so the default view must be the one that answers the job.

## At the `artifact_screenshot` check

Screenshot at `width: 360`, the default 720 and `1200`, each with `theme: "light"` and
`theme: "dark"`. Then run the checks of `SKILL.md` section 9. Nothing in the result's
`loadFailures`, and an `outline` that lists the headings, labels and values in reading order.
