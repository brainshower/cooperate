# Workflow: Execution & Worker Delegation (Phase 6)

## Search Strategy Hierarchy
1. **Web search first**: Use whichever web search is available:
   - If **Brave MCP is configured**: `brave_search_brave_web_search` for general queries, `brave_search_brave_news_search` for current events, `brave_search_brave_llm_context` for extracted page content.
   - If **no MCP configured**: Use `{{brand.pinned.cliCommand}} search "<query>"` through `bash` (runs through the provider in Settings → Agent → Search). It returns ranked results with snippets; use `--markdown` to normalize text, `--json` for structured output with content fields where available.
   - **Run web searches one at a time.** The search provider rate-limits (Brave's lower plans allow about 1 query per second), so parallel or rapid back-to-back searches fail with HTTP 429. Don't fire several searches in the same step or in parallel tool calls. In a loop, pause about a second between queries (`sleep 1`). On a 429, wait a few seconds and retry once.
   - **Never open a search engine results page (Google, Bing, DuckDuckGo) in the browser.** They come back empty. Search with the tools above, then open the result URLs in the browser.
   - **Find the field's own index first** for landscape or "who leads" questions: search for `awesome <topic>`, `<topic> leaderboard`, `<topic> benchmark`, and read those catalogues before ranking anything. They list players you won't find otherwise.
   - Search with the current year when recency matters, and check publication dates.
2. **In-browser reading, search-first**: Navigate promising results in the agent browser so the user can watch. For sequential reading, use `browser_navigate` to reuse the current tab. Before reading a long or unfamiliar page in full, use `browser_search` with keywords likely to appear (try a few variants, e.g. "pricing", "cost", "seat") to BM25-rank sections of the *currently loaded* page and get back section handles with snippets — this works without pulling the whole page into context, and can be done as soon as the page is loaded even before you'd otherwise commit to reading it. Then use `browser_read({ section: handle })` to pull just the matching section(s) instead of the whole document. Fall back to a full `browser_read` (no `section`) only when you genuinely need the whole page, or when a keyword search turns up nothing useful. Note: `browser_search` reuses a cached snapshot for up to ~15 minutes idle; pass `refresh: true` if the page content may have changed, and re-search (handles go stale) after any navigation.
   - **When a section comes back thin or empty**: card/link-styled content (e.g. a service grid where each card is one big `<a>`) can lose its body text in the markdown conversion, leaving only a heading. Before concluding the content isn't there, run `browser_snapshot` — it lists every navigable/interactive element (links, buttons, headings) with its full accessible name, which often contains the body copy the markdown view dropped. Use it both to verify the real content exists and to get a current `ref` to click into a dedicated page for a fuller answer.
3. **Workspace search**: `workspace_search` for local files and binary documents already in the workspace.
4. **Download notable artifacts**: Download substantial online PDFs/reports into the workspace so they become searchable via `workspace_search` for the rest of the project.

## Non-HTML Content: Known Limits (tested)
The in-browser tools (`browser_search`, `browser_read`, `browser_snapshot`) only work against a normal, rendered HTML page. Verified behavior on other content types:
- **PDFs opened directly in the browser**: all three tools return a clean empty result (`{"empty": true, "reason": "no-content"}`) — no error, but no content either. Confirmed on both a trivial PDF and a full-length paper. The browser's native PDF viewer renders to a canvas, not a readable DOM.
  - **Rule**: never try to `browser_search`/`browser_read` a PDF in place. Download it into the workspace instead (step 4 above) and use `workspace_search` / `workspace_outline` / `workspace_read`, which do see inside PDFs.
  - **Scope the search to just the downloaded file(s)**: `workspace_search` takes an `includes` array of globs (CLI: repeatable `--include`), confirmed to scope a search to one exact path, a named list of paths, or a folder (e.g. `includes: ["downloads/report.pdf"]` or `["downloads/**"]`). Use this right after downloading so the search hits only the new artifact(s) instead of the whole workspace index.
- **Raw/plain-text Markdown or text files** (served as `text/plain`, e.g. a `raw.githubusercontent.com/.../README.md` URL): all three browser tools fail outright with a script-execution error. The plain-text viewer has no scriptable DOM.
  - **Rule**: don't open raw `.md`/`.txt` URLs directly in the browser. If a rendered HTML version exists (e.g. GitHub's normal blob/view page instead of the `raw.` host), navigate there instead — rendered Markdown-as-HTML works completely normally with all three tools. Otherwise, fetch the raw file with `curl` (per the web-vs-curl rule: no page to show, so this is legitimate) and save/read it as a workspace file.
- **Markdown rendered as HTML** (GitHub's rendered view, most docs sites): no special handling needed — it's an ordinary HTML page to the browser, and `browser_search`/`browser_read`/`browser_snapshot` all behave as documented above.

## Blocked Pages: Bot Checks and Access Walls (tested)
Some sites sometimes show an anti-bot check instead of the page. It is intermittent: the same site can load fine one minute and be blocked after several quick page loads.

- **How it shows up**: `browser_read`/`browser_search` return `reason: bot-challenge`. An ambiguous `no-content` or timeout still requires `browser_snapshot`; a title like "Just a moment...", "Attention Required", or "Verify you are human", or an empty element list with a CAPTCHA, means a bot check rather than a missing page.
- **When the page matters** (main source for a claim, an official announcement, a number you will cite):
  - **Rule**: do not retry or open another browser. Ask once with `ask_user` (`reason: acquire`, the same `panelId`), naming the site and page: "This site is showing a bot check on the announcement. Could you clear it in my browser?" Wait for Done, take a fresh `browser_snapshot`, then retry the read once. If it remains blocked, defer the site and report it. The clearance lands in the shared Agent jar and usually covers that site for a while, so batch other pages from the same site straight after.
- **When the page is one of several sources for a story** (news coverage, commentary):
  - **Rule**: read the same story elsewhere instead of asking: syndicated copies, the company's own post, another outlet's coverage, or the news-search result's extra snippets. Cite the source you actually read.
- **Either way**:
  - **Rule**: if the human declines, use another source and report the blocked page. Do not ask again.
  - **Rule**: never switch sources silently. Note the block on the to-do card, and in the closing message list each page you could not read and what you used instead.
  - **Rule**: don't retry the blocked page in a loop. Each retry makes the block more likely to stick.

### Spreading out visits to one site
The tools cannot see a site's rate limits, so pace visits by order rather than by guessing a delay:
- Interleave sites. Read a story from site A, then B, then C, rather than five pages from site A in a row.
- Once a site has shown a bot check, move its remaining pages to the end of the queue (or to after the user clears it) instead of pressing on.
- Prefer one wide news search that returns many outlets over many pages from one outlet.

## Explicit API Rate Limits
This is for tool or API errors that explicitly say HTTP 429, `rate-limited`, or "Too Many Requests", not bot-check pages or ordinary timeouts.

- **Rule**: if the error supplies a numeric `Retry-After` of 60 seconds or less, call `rate_limit_pause` for that many seconds. If it supplies no usable delay, call `rate_limit_pause({ seconds: 5 })`.
- **Rule**: retry the identical request once after the pause. Never retry rate-limit failures in parallel or in a loop.
- **Rule**: on a second rate-limit failure, or when the requested delay is over 60 seconds, defer that provider or site, continue with other sources, and record the limitation on the card and in the closing message.
- **Scope**: this handles errors returned by {{brand.name}} or external tools. It cannot handle model-provider throttling that prevents your turn itself from running.

**{{brand.name}}-native mid-research**: Periodically check `{{brand.pinned.cliCommand}} context` if the user goes quiet — they may have focused on a panel, card, or document that signals a new direction or a question they want answered next.

## Browser Lifecycle Rules
- **One window per group of related pages.** Use `browser_navigate` to read sequentially. To keep sources available for the user to review, add them as tabs with `{{brand.pinned.cliCommand}} browser new-tab <url> --panel <panel-id>`. With only the built-in browser tools, reuse the current page and keep source links in the research notes.
- **Separate windows for simultaneous viewing.** Use a second window for side-by-side comparison or an independent task. Size each new window with `browser_open`'s `size: { width, height }` or `{{brand.pinned.cliCommand}} browser new-panel <url> --size WIDTHxHEIGHT`, allowing canvas space for both windows.
- **Closed when finished**: reporting `done` with `report_outcome` closes the browsers you opened for the work; name what should stay open as `deliverables`.
- **Do not close unowned panels**: Never close human-owned or shared panels.

## Worker Delegation Guidelines
**Why workers:** a worker has its own context window. It reads the long pages and returns a short summary, so your context stays free for planning and synthesis. That is the main benefit. Parallel speed is secondary, and it isn't free: each worker is a full agent with its own browser, so it uses extra tokens (multi-agent research can use several times the tokens of a single agent) and slows the user's machine.

**Do it yourself** when the work is quick and targeted, needs back-and-forth with the user, or shares a lot of context with the next step. A comparison of three named items that each take a few searches is usually yours to do.

**Use a worker** when a piece is self-contained, would put a lot of raw material into your context (many long pages, a document set, a deep dive per item), and can come back as a short summary.

**How many, and when:** usually 1–2, rarely more than 3. Prefer fewer workers with more cards each over one worker per card. **Run them one at a time by default:** spawn one worker with a batch of the work, wait for its summary, then spawn the next. All workers in one `spawn_agent` call run in parallel, which loads the user's machine; spawn several together only when the user says speed matters.

Good uses:
- **Research workers**: Investigate independent sub-questions, competitors, or source clusters.
- **Fact-check workers**: Assigned to the `Needs Verification` column — re-evaluate each claim against its cited source and return pass/fail with reasoning. Flag anything unsupported or where the source doesn't support what's claimed.
- **Bulk web digging**: Process repetitive link checks or data extraction.

### Worker Briefing Template
How to hand work to a worker in `spawn_agent`:
- **Usual: `task` + `cardIds`.** Write the brief in `task` and pass the worker's cards in `cardIds`. The worker gets your brief followed by each card's details, and it holds those cards, so it can move them through the columns.
- **`cardIds` alone** when the cards already say everything (write the detail into them first).
- **`board` alone** for a persistent worker that pulls cards with `board_next` until none remain. `board` can't be combined with `task` or `cardIds`.
- Don't name cards only inside `task` text: the worker won't hold them and can't move them.

What the brief contains:
- **Goal**: one-line headline (≤110 chars).
- **Task**: the specific sub-question(s), the sources or folders to read, and the return format (findings with source URL or workspace path per claim, and a length cap so the summary stays small).
- **Board hygiene**: the card ID(s) to claim, comment on and move through the columns.
- **Browser hygiene**: Instruct the worker to reuse one window across its cards, keep related pages in tabs if they need to stay open, and prefer `browser_search` + targeted `browser_read` over full-page reads. Close the worker's own browsers before reporting its outcome.

## Citation Requirements
- Attach source URLs or local workspace file paths directly to card/map comments upon capture.
- Distinguish clearly between source statements and agent inferences.
- Record **what each figure is about**: a speed or cost number from one product's page belongs to that product only. Note whether a source is the vendor itself or independent.

## In a voice chat
- Keep the spoken reply to one or two sentences. The findings go in the deliverable, card comments and map, never in the reply.
- Still propose where to save a file and wait for the answer before writing it.
- Delegate heavy multi-source reading to a worker as you would in a typed chat; the voice reply then reports what the worker found.
