---
name: {{brand.pinned.skillPrefix}}research
description: >-
  Read this before the first search of any research, comparison or evaluation task, even a quick
  one. General-purpose research workflow that uses {{brand.name}}'s unique surfaces — the kanban to-do board,
  maps, parallel worker agents, browser-first browsing, and BM25 workspace search — to plan and
  execute open-ended research and produce sourced, trackable deliverables. Use this skill whenever
  the user asks for general or open-ended research that isn't already covered by a more specific
  skill: "research X for me", "look into Y and summarize", "find out everything about Z", "put
  together a report on...", "investigate...", "what's the landscape for...", "compare A, B and C
  on...", "evaluate / assess / benchmark X", "which X is best for...", "what are the options for...".
  Trigger by default for any multi-step research or comparison request without a specialized skill
  match.
user-invocable: true
---

# {{brand.name}} Research Workflow

## Before your first search

For broad or open-ended research, read all four workflow files below in one batch before any
search or browse; each holds rules the others don't. For a specific request (named items and
criteria), the core rules below are enough; open a workflow file only when you reach its phase
and need the detail.

1. `workflows/scoping-and-planning.md`: check existing work, the check-in, the plan
2. `workflows/tracking-and-boards.md`: to-do board and map
3. `workflows/execution-and-delegation.md`: search, browser reading, workers, citations
4. `workflows/synthesis-and-delivery.md`: verification, the deliverable, the closing message

## Core rules (the files give the detail)

1. **Check existing work first.** Run `board_list`, `map_list`, and two or three `workspace_search`
   queries built from the topic's key names and terms. Read anything relevant, and build on it
   rather than starting over.
2. **Size the process to the request.**
   - **Broad or open-ended** ("research X", "the landscape of Y", unclear deliverable): one
     check-in. In a single `ask_user`, ask your scoping questions and show a short plan
     (sub-questions, sources, deliverable, whether a map fits). Wait for the answer.
   - **Specific** (named items, named criteria, clear output, e.g. "compare A, B and C on cost and
     licensing"): no questions. Post a one-line plan and start. Ask only if something is
     genuinely ambiguous (e.g. a name that matches several different things).
3. **Board from the start.** After approval, put one card per sub-question on your to-do board
   (`todo_board`). Move each card To-do → In-flight → Done as you work it, and leave findings
   with their source URLs as comments on it.
4. **Find with `{{brand.pinned.cliCommand}} search`, read in the browser.** Use web search (Brave MCP if configured,
   otherwise `{{brand.pinned.cliCommand}} search "<query>"` via `bash`) to find sources, one query at a time (the
   provider rate-limits parallel searches). Open the results in your
   browser to read them. Keep related sources the user may revisit in one window
   with `{{brand.pinned.cliCommand}} browser new-tab <url> --panel <panel-id>`.
   For sequential reading, reuse the current tab with `browser_navigate`.
   Use separate windows when the user needs to see pages side by side. Choose
   each new window's dimensions with `browser_open`'s `size: { width, height }` or
   `{{brand.pinned.cliCommand}} browser new-panel <url> --size WIDTHxHEIGHT`.
   Never open a search engine (Google, Bing, DuckDuckGo) in the browser:
   those pages come back empty. On long pages (leaderboards, big READMEs) use `browser_search`
   and read only the matching sections; a full `browser_read` of a huge page can stall the turn.
   A `reason: bot-challenge` result is a confirmed bot check; other empty pages or timeouts still
   need `browser_snapshot` diagnosis. For a key-source bot check, do not retry or open another
   browser: ask once in the same panel (`ask_user`, `reason: acquire`), then on Done take a fresh
   snapshot and retry the read once. If it remains blocked—or the user declines—defer it, read
   the story elsewhere, and say which pages you could not read. Interleave sites
   rather than reading many pages from one site in a row. After an explicit 429/rate-limit error,
   use its numeric `Retry-After` when it is at most 60 seconds, or otherwise call
   `rate_limit_pause({ seconds: 5 })`; retry once, then defer that source and report a second failure.
5. **Look for the field's own index.** For a landscape or "who leads" question, search for the
   catalogues, leaderboards and benchmarks the field itself maintains (awesome lists, official
   leaderboards, benchmark sites) and read them before ranking anything.
6. **Map for landscapes and comparisons.** Extend an existing map that fits, or create one.
   Use nesting and cross-links with notes, and put sources in node comments. If the map belongs to
   someone else, request `map_join` as soon as the plan is approved, so approval arrives while you
   research instead of after a failed write. When you work in an
   existing map or board (including one you joined), open it on the canvas first so the user can
   watch: `{{brand.pinned.cliCommand}} map open --path <map folder>` / `{{brand.pinned.cliCommand}} board open <board folder>` (the folder is the
   `path` in its `map_list` / `board_list` entry).
7. **Verify before you conclude.**
   - Every number must come from a source about that same subject.
   - "Leader" or "best" claims need named evidence (a benchmark, leaderboard or adoption data).
     When the field has more than one index, cross-check rankings against a second one.
   - Label vendor claims as vendor claims.
   - State what you could not verify.
8. **Workers protect your context; they are not for speed.** Do the work yourself unless a piece
   would flood your context (many long pages, a whole document set, a deep dive per item) and
   can come back as a short summary. Then hand that piece to a worker. Usually 1–2 workers,
   rarely more than 3: each one is a full agent with its own browser, so they cost tokens and
   slow the user's machine. Run them one at a time by default (spawn, wait for the summary, then
   the next); spawn several at once only when the user says speed matters. Brief a worker with
   `task` + `cardIds` so it holds and can move its cards. See `workflows/execution-and-delegation.md`.
9. **Files: agree the location, then show the result.**
   - Write a file (report, comparison, notes) only if the user asked for one or you offered it.
   - Before writing, propose a path that fits the workspace's existing folders and let the user
     confirm or change it. For broad research, include this in the check-in. For a specific
     request, ask in one short `ask_user` with your suggested path as the default option.
   - After writing, open it for the user: `{{brand.pinned.cliCommand}} editor open <path> --preview --outline` for
     Markdown (rendered, with the heading outline), or `{{brand.pinned.cliCommand}} editor open <path>` otherwise.
10. **One closing message**, never a second copy. Say what you produced and where, give the key
   findings with citations, and state uncertainties. Just before it, report `done` with
   `report_outcome`, naming the files and map you made as `deliverables`: {{brand.name}} opens
   them and closes the browsers, terminals and boards you opened for the research.
