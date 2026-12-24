# Workflow: Scoping & Planning (Phases 1–4)

## Phase 1: Understand the Goal
Before touching any tool, work out:
- What question(s) the research is meant to answer.
- What the user will *do* with the output (this shapes depth, tone and structure).
- Obvious scope boundaries (time range, geography, competitors, etc.).

**{{brand.name}}-native**: Run `{{brand.pinned.cliCommand}} context` to check what the user last captured on the canvas. It often shows an implicit scope that wasn't spelled out.

## Phase 2: Check Existing Knowledge (required, before any web search)
Do all three of these:
- **Existing boards and maps**: run `board_list` and `map_list`. If a map or board covers the topic or something next to it, read it with `map_read` / `board_show` and plan to extend it.
- **Workspace files**: run two or three `workspace_search` queries built from the topic's specific names and terms (product names, model names, key phrases), not generic words. Read the relevant hits with `workspace_read` (pass the hit's `section`).
- **Quick lead-finding on the web**: run one or two web searches to size the plan and spot the key sources, including the field's own catalogues and leaderboards. Use Brave MCP (`brave_search_brave_web_search`) if configured, otherwise `{{brand.pinned.cliCommand}} search "<query>"`.

Note what you found. The plan must say what existing work it builds on.

## Phase 3 + 4: Check-in (sized by scope)
**Specific requests** (named items, named criteria, clear output) skip the check-in: post a one-line plan in chat ("Comparing A, B, C on X and Y; table in chat, notes on the board") and continue. Ask only about genuine ambiguity, such as a name that matches several unrelated things.

**Broad or open-ended requests**: combine the open questions and the plan into a **single `ask_user` call**:
- **Questions** (only those that change the work): the deliverable (map, Markdown report, comparison table…), scope inclusions/exclusions, and, if a file will be written, its location. Suggest a path that fits the existing folders (look at `docs/` and similar first) as the default option.
- **Short plan**: sub-questions (these become board cards), the sources to use, whether workers are needed, the deliverable, and the existing work it builds on.
- Offer sensible defaults as options so the user can approve in one click.

**For broad requests, wait for the answer before Phase 5.** If the user changes the plan, adjust it. Ask a second time only if the change creates a real new question.
