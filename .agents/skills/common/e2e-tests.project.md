# Project profile — CateKW E2E tests

This public profile covers commands, fixtures and E2E rules. The accompanying
`e2e-tests.review.md` covers private traceability and review records.

---

## Where things live

- **Specs:** `e2e/*.spec.ts` (flat folder). Discovery: `testDir: './e2e'` plus
  Playwright's default `*.spec.ts` / `*.test.ts` pattern, minus `testIgnore` in
  `playwright.config.ts`. Files named `*.demo.ts` or without a spec suffix never run.
- **Fixtures:** `e2e/fixtures/`. `electron-app.ts` is the one place the app is
  launched (`_electron.launch()`); every family launcher builds on it.
- **App source the tests exercise:** `src/` (`main/`, `preload/`, `renderer/`,
  `shared/`, `agent/`); the renderer harness is
  `src/renderer/lib/e2eHarness.ts`. Read the code behind a behavior before
  recommending on a finding.

## Commands

All from the repository root:

| Purpose | Command |
|---|---|
| List every test | `E2E_INCLUDE_PERF=1 E2E_INCLUDE_PROFILE=1 npx playwright test --list`, then the same with `E2E_ENGINES=1` for the extension-source engine lane, which the first list leaves out (default run alone: drop the env vars) |
| Status of selected tests or the suite | `npm run test:e2e:status -- <file>[:<line>] … --family <name> --grep "<title text>"` selects by any combination of file, line, family and title. `--all` includes every tier and lane. `--context` adds private plan context, `--table` prints a terminal summary and `--no-types` skips the type check, and `--fix` applies automatic fixes. `fix` means a scripted check failed, `review` means a decision is pending, and `ok` means nothing is needed. |
| Run one spec | `npx playwright test e2e/<file>.spec.ts` (an engine-lane spec, listed in `playwright.config.ts`: `E2E_ENGINES=1 npx playwright test e2e/<file>.spec.ts`) |
| Run one test | `npx playwright test e2e/<file>.spec.ts -g "<title text>"` |
| Re-run failures | `npx playwright test --last-failed` |
| Real-focus tier (takes the screen; only on request) | `npm run test:e2e:focus` (`E2E_REAL_FOCUS=1 playwright test --grep @focus`; add a file to narrow it) |
| Lint one spec (review / author step) | `npx eslint e2e/<file>.spec.ts` — must report zero warnings |
| Type-check (covers `e2e/` and `src/`) | `npm run typecheck` (`tsc` on `tsconfig.json`, then `config/tsconfig.e2e.json`) |
| Open a failed test's trace | `npx playwright show-trace test-results/<test folder>/app-trace.zip` |
| Wrong line numbers in `--list` or in failures | `npx playwright clear-cache` (a stale transform cache reported old positions for 25 files on 2026-11-14) |
| Unit tests for one area | `npx vitest run --maxWorkers=2 <path>` |
| Build before e2e (main/renderer changes) | `npm run build` |
| Full suite on macOS (only when the profile says) | `caffeinate -dims npm run test:e2e:ci` |
| Full suite on Linux (desktop with systemd) | `systemd-inhibit --what=sleep:idle --mode=block --why="Cate E2E validation" npm run test:e2e:ci` |

The e2e suite runs the **built** app (`dist/`): rebuild after changing app code, or the
test runs against the old code. Note the user's own app runs from the same `dist/`.

## Guardrails — follow exactly

- **One test job at a time on this machine.** Never run test suites in parallel across
  agents. Vitest: `--maxWorkers=2` for focused runs (4 only for a full run). The lead
  runs the changed specs serially.
- **Never run the full e2e suite during a review batch or during feature work.** Run
  only the specs created or changed. The full suite (~1.1 h, serial) runs once, at the
  end of the whole review or program of work, when the user asks.
- **Long runs:** on macOS, wrap in `caffeinate -dims`; the Mac sleeps after ~1 minute
  idle and a sleeping machine fails tests at random. Wake it first with
  `caffeinate -u -t 5`. On a Linux desktop with systemd, use the `systemd-inhibit`
  command above to block sleep and idle for the duration of the run. A headless CI
  runner with no suspend service can run `npm run test:e2e:ci` directly.
- **Fresh worktree:** run `npm run runtime:tarball` at the repository root first, or agents and
  terminals fail to start.
- **Shared checkout:** another agent may be editing the same tree. Stage only files you
  changed.
- **Evidence** (screenshots, traces, logs) is local only; never commit it.
- **Test naming:** files are named by subject — never by phase, round, "gaps" or "fix".

## Case-ID grammar

- `T-<layer>-<nn>` (legacy short form, e.g. `T-E-006`) or
  `T-<layer>-<phase>.<sub>.<nn>` (e.g. `T-E-2.3.01`, `T-E-5B.1.02`). The phase part is
  written as the phase docs write it and may contain a letter.
- Layers valid in E2E titles: `E` (E2E), `I` (integration through the UI), `A`
  (acceptance). Also valid: `INV-<nn>` (invariant), `AUX-<…>` (auxiliary evidence).
- **New cases use the phase-qualified form** — except when adding cases to an existing
  plan that uses short IDs: continue that plan's own sequence (Phase 13's REQ-026 cases
  T-E-024 … T-E-031 did).
- **Short IDs are not unique.** `T-E-008` is defined in about ten Test Plans, and
  `T-E-024` names a case in both `browser-partitions` (Phase 1) and `hover-zoom`
  (Phase 13). A short ID means something only with the Test Plan key in the file
  header: resolve every ID through it, and the trace-check must too.
- Regex: `^(T-[EIA]-(\d{2,3}|[0-9]+[A-Za-z]?\.\d+\.\d{2,})|INV-\d+|AUX-\S+)\s+\S`
- Shapes found on 2026-11-14 that the review must resolve: `T-U-…` (19, unit IDs in e2e
  titles), `T-M-…` (5, manual IDs), `T-E-<nn>b` (3), `T-E-<n>.<n>` (1); 52 titles with
  several IDs.

## Fixtures — which to use

| Surface | Fixture |
|---|---|
| General app / canvas / panels | `electron-app.ts` (`launchApp`, helpers like `getNodeRect`) |
| Board (Kanban) | `board-test.ts` → `boardFixture` |
| Map | `map-test.ts` / `map-app.ts` |
| Voice | `voice-app.ts`, `voiceFakes.ts`, recorded WAVs in `e2e/fixtures/voice/` |
| Context capture | `context-app.ts` |
| Window switcher / hover / zoom | `switcher-app.ts` |
| Camera settling | `camera.ts` (`settleCamera`) |
| Extensions | fixture apps in `e2e/fixtures/extensions/` |
| A server and a joining copy (joined workspaces, the server's own controls) | `server-pair.ts` (`test` with `serverPair`, `serverCopy`, `stoppedServerPair`; `openWorkspaceFolder`, `quitCopy`, `relaunchCopy`) |
| One copy connecting to a server over the E2E loopback (no SSH) | `remote-connection.ts` |
| The Workspace Chooser: a copy's history, saved sessions and trusted folders written before launch | `workspace-chooser.ts` (`chooserProfile`, `seedProfile`, `historyEntry`, `savedSession`, `launchCopy`, `quitCleanly`, `chooser`, `windowWorkspaces`) |

- **How a copy starts** (Remote Works Like Local REQ-020; `src/main/launchOptions.ts`).
  A real launch starts at the Workspace Chooser; a test copy does not, so specs keep
  today's start. `launchApp()` with no `start` reopens what the copy's profile saved
  and, with nothing saved, opens a fresh temporary folder named `Workspace` as its
  workspace (trusted, no prompt), then waits for a canvas. `launchApp({ start:
  'chooser' })` starts at the chooser and waits for `[data-chooser]`; `start: '<abs
  path>'` opens that folder instead of a fresh one. In `server-pair.ts` set
  `CATE_E2E_START` in `serverEnv` / `joiningEnv`. The app driver takes `start
  --chooser`. The option is honoured only with `CATE_E2E=1` in an unpackaged build.
  A spec that needs a workspace with no folder (the welcome page, until it is removed)
  makes one with `__cateE2E.addWorkspace()` and selects it; choosing it drops the start
  workspace, as the untitled one was dropped. Workspaces added through the chooser's
  "Add to this window" keep it.

- **Model provider:** `faux-pi.ts` (scripted, no real model or key). Real models only in
  `@live`-tier tests.
- **Renderer harness:** `window.__cateE2E` (`src/renderer/lib/e2eHarness.ts`), for
  arranging state and reading state that has no visible form.

## Windows stay off screen

The developer may use the Mac while tests run, so no test window may appear or take focus (standard
§4, *Never take over the screen*). How the project keeps it that way:

- **The app hides its own windows.** Under `CATE_E2E=1` every window the app opens goes
  through `revealWindow` (`src/main/windows/reveal.ts`), which leaves it hidden; the
  dock icon is hidden too. App code never calls `win.show()` directly — use
  `revealWindow`.
- **`launchApp` blocks the screen.** In the default run it replaces `show()` and
  `app.focus()` in the launched app with no-ops, so nothing — test, fixture or app —
  can put a window on screen. The block is lifted only for the opt-in lanes below.
- **Focus is simulated.** `focusHiddenWindow(app, page)` (`electron-app.ts`) makes a
  hidden window "the focused one" the way the app checks: `isFocused()` is true for it
  and false for the others, its `focus` event fires (main's last-focused record moves)
  and its page has CDP focus. Menu commands that act on the focused window
  (`getFocusedWindow()`) then work. `focusWindowOf` / `detachToWindow`
  (`context-app.ts`) use it.
- **Size a hidden window with `setBounds`** — the renderer gets the new size; no
  `show()` needed. The page reports `document.hasFocus()` true and
  `visibilityState` "visible" even though the window is hidden (Playwright's focus
  emulation).
- **What does not work** (measured 2026-11-19, macOS): `showInactive()` or opacity 0
  never gives a window OS focus, and `focus()` on a hidden window is a harmless no-op.
  Only `show()` gives real OS focus (`isFocused()`, `getFocusedWebContents()`), and it
  brings Cate in front of the developer’s active window.
- **The `@focus` tier** is for the few tests whose objective is real OS focus — which
  web contents the OS hands keys to (`webContents.getFocusedWebContents()`), such as a
  browser page losing focus to the canvas. Tag the test `{ tag: '@focus' }` and take
  focus with `takeRealFocus(app, page)` (`electron-app.ts`), which throws outside the
  tier. The default run excludes the tag; run it with `npm run test:e2e:focus`
  (`E2E_REAL_FOCUS=1`), only when the requester asks or at the end of a program next to the full
  suite, while nobody is using the machine. Don't move a test there because it is hard
  to make pass hidden: simulate focus first.
- **Perf and profile lanes** (`perf: true, visible: true`, `profileLane.ts`) show windows
  on purpose — rendering speed must be measured on screen. They are opt-in already and
  run only on request.

## Failure evidence

`launchApp` (`e2e/fixtures/electron-app.ts`) records a Playwright trace for every app it
starts, and `closeApp` keeps it only when the test failed, with a screenshot of the main
window: `test-results/<test>/app-failure.png` and `app-trace.zip` (`app-2-…` for a second
app in the same test). Config-level `use.trace` does not cover `_electron.launch()`, so
this is the only place it happens. Tracing costs about 5% (measured 2026-11-14:
`hover-zoom` + `board-links` 26 s → 28 s); `E2E_TRACE=0` turns it off.

**Limit:** evidence is decided when the app closes. A test that closes its own app
inside the test body (a `finally`, 14 files on 2026-11-14) closes it while the test
still reads as passing, so it gets none. Close apps in `afterEach` or a fixture.

## Lint and tooling status (2026-11-14, sub-phase A)

- `e2e/**/*.ts` is linted with `eslint-plugin-playwright` (recommended set),
  `@typescript-eslint/no-floating-promises` (typed, through `config/tsconfig.e2e.json`) and two
  project rules, `e2e/case-id` and `e2e/purpose-header` (`scripts/eslint-rules/`, tested in
  `scripts/e2eLintRules.test.mjs`) — **all warnings** while the suite is reviewed.
  The status command reports the current diagnostics on the selected specs.
- For a requirement borrowed from another plan, add
  `{ type: 'requirement-source', description: 'REQ-042: voice-interface' }`
  alongside the `requirement` statement. Use `REQ-<id>: <plan-key>` once per
  borrowed ID in the test. `scripts/e2eStatus.mjs` resolves the key through
  the private checkout's plan-key list. It uses only that plan's Requirements text for the ID's
  validation, drafting and `Requirement confirmed` hash. IDs without an
  explicit source use the test's resolved case plans. A malformed source,
  duplicate source, unmatched requirement annotation or unknown plan key is
  reported as `requirement/source`. A missing requirement in the named
  source is reported as `requirement/unknown`. Case coverage follows the
  existing case IDs and plan annotations.
- A deliberate exception is a line-level disable with its reason:
  `// eslint-disable-next-line playwright/<rule> -- <why>`.
- `npm run typecheck` covers `e2e/` (`config/tsconfig.e2e.json`, `allowJs` for the `.mjs`
  helpers in `scripts/`). It was clean after sub-phase A; keep it clean.
- Rules flip from warn to error once every file has been reviewed and lints clean.
- Playwright is `^1.60`: `test.step` with `box`, `timeout` and `location` is available.
  No spec uses `test.step` yet; 90 specs contain `for … of` loops, some of which loop
  over behaviors inside one test (e.g. `voice-keys` "Enter sends all three recording
  modes…") — check these against B9.
- **Coverage preference:** This project expects extensive coverage, with normal and failure cases.
  Duplicate or wrong-layer findings (B6/B7) are recommendations for the maintainer, never
  deletions.

## Known environment flakes

- `@focus`-tier tests assert OS-level focus (`getFocusedWebContents`); they fail if
  another app takes focus during the run (`hover-zoom.spec.ts` T-E-025 / T-E-030: 1
  run in 3 on 2026-11-14). Check `BrowserWindow.getFocusedWindow()` before treating a
  failure as a bug.

## Fixture pitfalls

- **`closeApp` kills an app whose quit is waiting on a question.** It waits 10 s for
  `electronApp.close()`, then SIGKILLs. A quit that stops at the "terminal still
  running" or "Warn before quit" question never completes, so nothing Cate saves on
  quit runs. For a restart case, quit the way a user does — stub
  `dialog.showMessageBox` to answer Quit, `app.quit()`, require exit code 0 (as
  `browser-partitions.spec.ts` `restart()`, `git-monitor-quit.spec.ts`) — then
  relaunch with the same `userDataDir`.
- **`closeApp` decides failure evidence** (see *Failure evidence*): close apps after
  the test body, not inside it.
- **Shared profiles across tests hide bugs.** `browser-partitions` shared one
  `userDataDir` until 2026-11-14; T-E-011 passed on cookies from earlier tests while
  the app was losing fresh logins on quit (E2E-007). Give each test its own.
