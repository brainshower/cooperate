# Workflow: Tracking & Knowledge Mapping (Phase 5)

## Board Setup
As soon as the plan is approved, and before any research, open your to-do board with `todo_board` and add one card per sub-question from the plan, all in **To-do**. Don't create cards straight into Done, and don't add the board halfway through.

### Columns
Use the to-do board's columns: **To-do → In-flight → Done**.
- Move a card to **In-flight** when you start it, and to **Done** when its findings are recorded.
- Mark verification status in the card's comment (`verified` / `unverified: <why>`).
- A dropped lead goes to Done with a comment starting `Dropped:` and the reason.
- Create a separate board with more columns (e.g. Needs Verification, Verified) only for large jobs where fact-check workers need their own column.

### Working the Board
- One card per sub-question, competitor, or source cluster.
- Every card you finish gets a comment with its findings and their source URLs before it moves to Done.
- Leave findings, source URLs/paths, and decisions as **comments** on cards (this forms the research log).
- As a non-owner participant, cards you add are yours to move; do not claim them with `board_next`. Owners and humans leave cards unassigned unless they pass `assign`. Use `board_next` to claim existing unassigned work and `board_show` to survey without claiming. Do not assign via `board_assign` to peers.
- When a worker completes a card, it should update the corresponding map node (if one exists) with its findings, keeping board and map in sync.
- **Cross-link**: note the board card ID in the related map node comment so findings are traceable in both directions.

## Knowledge Maps
When the ask is a breakdown, comparison, or landscape, build a map. It's expected, not optional:
- Extend an existing map found in scoping if one fits (add a branch); otherwise create one with `map_create`, then add nodes with `map_apply`. Say which you chose and why.
- **Show the map you're working in.** A map you create opens on the canvas automatically; an existing one (including one you joined with `map_join`) does not. Before your first edit, open it with `{{brand.pinned.cliCommand}} map open --path <map folder>`, using the `path` from its `map_list` entry, so the user can watch without hunting for it. Do the same for an existing board with `{{brand.pinned.cliCommand}} board open <board folder>`.
- Use nesting for part-of/kind-of/detail-of relationships.
- Use cross-branch `link`s with short notes for dependency/contradiction/shared-source relationships.
- **Target three levels of depth** as the default — Level 1 for major themes, Level 2 for specific entities or sub-topics, Level 3 for key details, evidence, or distinguishing facts. Go deeper only when the topic genuinely requires it; do not stop at one or two levels just because the skeleton was set up that way.
- Keep node bodies short (a sentence or two); place detailed evidence and source URLs in node **comments**.
