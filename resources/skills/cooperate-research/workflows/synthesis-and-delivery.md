# Workflow: Synthesis & Delivery (Phase 7)

## Verification Pass (before writing conclusions)
Check every claim you are about to make:
- **Right subject**: each number or quote comes from a source about that exact subject. Never carry one product's figures (speed, cost, scores) over to a different product or category.
- **Rankings need evidence**: "leader", "best", "most popular" must name the benchmark, leaderboard or adoption data behind it. If you have none, say "notable" instead and explain the gap. If the field has several indexes, cross-check against a second one and note where they disagree.
- **Vendor vs independent**: label vendor-reported results as such, and prefer independent ones.
- **Coverage**: check your list against the field's own catalogue or leaderboard (see execution). Name notable omissions, or say why they were left out.
- **Dates**: note how current each key source is.

## Produce Deliverables
Choose the format that shows the finding best. Both chat and Markdown documents render tables and Mermaid diagrams:
- **Table:** items compared across criteria.
- **`quadrantChart`:** positioning options on two axes, e.g. capability vs cost, or maturity vs fit.
- **`xychart-beta`:** one number across items, e.g. benchmark scores.
- **`timeline`:** "what changed since" and release history (dated points).
- **`gantt`:** phases or projects with start and end dates; group rows into `section`s and keep it to about 15–20 bars.
- **`flowchart`:** an architecture, process or decision path, e.g. "which option to pick when…".
- **`mindmap`:** a quick landscape overview in chat when you aren't building a map.

Keep diagrams small, caption them, and keep numbers and citations in text or a table alongside them.

1. Save files only in the location the user agreed to (see SKILL.md rule 9), and/or finalize the map (nodes, links, sources in comments).
2. Open each document you wrote: `{{brand.pinned.cliCommand}} editor open <path> --preview --outline` for Markdown, `{{brand.pinned.cliCommand}} editor open <path>` for anything else. Open any map you built or extended with `{{brand.pinned.cliCommand}} map open --path <folder>`.
3. Move every remaining card to Done with a findings comment (dropped leads: `Dropped:` + reason).

## Cleanup & Reporting
- Report `done` with `report_outcome`, naming each document you wrote and the map as `deliverables`. {{brand.name}} opens them and closes the panels you opened for the research: browsers, terminals, finished workers, and the to-do board once every card is done. A board with unfinished cards stays.
- Send **one** closing message. Never post the summary twice. It covers:
  - what was produced and where (file paths, map name);
  - key conclusions, each with its citation, separating source statements from your inferences;
  - material uncertainties, what you couldn't verify, and anything deliberately out of scope;
  - each page you could not read because it was blocked or rate-limited, and what source you used instead;
