---
name: writing-notes
description: How to write sticky notes that read well at a glance, and how to group them by colour. Use it whenever you add or edit notes on a Sticky Board.
---

# Writing good sticky notes

A sticky note is read at a glance from across the board. It holds one idea, not a paragraph.

## One idea per note

- **The first line is the idea, in a few words.** It's what someone reads from across the board: "Pricing page", "Who owns onboarding?". No full stop.
- **Then a blank line, and at most two or three short lines of detail.** If it needs more, it's two notes, or it isn't a sticky note.
- **Questions are written as questions.** "Do we cut the free tier?" reads as open, where "Free tier" doesn't.
- **Use bullets (`• `) for a short list,** never for a single point.
- **Bold one or two words at most,** for what must stand out. Don't format a whole note.

## Colour means theme

- **Notes on the same theme share a colour,** and different themes use different colours. Before adding notes, look at what each colour already means on this board (`list-notes`) and follow it.
- **Don't use colour for priority or status** unless the board already does.
- **Red is for risks and blockers,** when the board has none yet.
- New notes the user adds start gold, so leave gold for the user's own notes where you can.

## Placing notes

`add-note` without a position puts a note at the bottom of its colour's column, so you rarely need to give one. Give a position only to start a new group in a particular place.

## Changing data

Always change notes through the board's actions (`add-note`, `move-note`, `edit-note`, `remove-note`), never by editing the board's files.
