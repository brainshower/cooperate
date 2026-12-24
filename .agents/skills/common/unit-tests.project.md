# Project profile — CateKW unit tests

This public profile covers paths, commands, the boundary list, shared fakes and guardrails for the **unit-tests** skill. The accompanying `unit-tests.review.md` covers private traceability and the review records. Run commands from the repository root.

---

## Where things live

- **Tests:** beside the code, `*.test.ts` (Node) and `*.test.tsx` (jsdom), under `src/`; also `scripts/**/*.test.mjs`, `src/main/sources/**/*.test.mjs`, `src/main/actions/**/*.test.mjs` and `e2e/fixtures/**/*.test.ts`.
- **Configs:**
  - `vitest.config.ts`: `npm test`. Aliases (the `electron-log` stub, the pi-tui stub), setup files (`src/test/localStorageShim.ts`, `src/test/i18nSetup.ts`, `src/renderer/drag/__tests__/setup.ts`), `restoreMocks: true`.
  - `config/vitest.engines.config.ts`: the engine and stress suites, listed in `scripts/engineTests.mjs`; `npm test` leaves them out. **Reviewed last** (review plan B.4): until that batch they keep their earlier lint and Vitest settings, so don't review, restyle or re-lint them in another batch.
  - `config/vitest.harness-journal.config.ts`, `config/vitest.live.config.ts` (live suites behind environment flags).
  - `scripts/mutation/*.vitest.config.ts`: the per-engine Stryker runs.
- **Source the tests exercise:** `src/` (`main/`, `preload/`, `renderer/`, `shared/`, `agent/`, `runtime/`, `cli/`). Read the code behind a behavior before judging a test or recommending on a finding.

## Tooling status

The review's tools are being built (Unit Test Review Plan, sub-phase A). Until a tool exists, use its fallback.

| Tool | Status | Fallback |
| --- | --- | --- |
| Status command (`npm run test:unit:status`, `scripts/unit-status.mjs`) | **In**: lint, types (and files the type check never sees), duplicate case IDs, review flags; privately the plan trace and the register | — |
| `@vitest/eslint-plugin` and the type-aware promise rules for tests | **In** (warnings; `eslint.config.mjs`). Baseline in the review plan §4.5 | — |
| Project lint rules `unit/purpose-header`, `unit/case-id`, `unit/requirement` (`scripts/eslint-rules/unit-*.mjs`) | **In** (warnings) | — |
| Source-text reads and project-module mocks | Flagged by the status command for review (not lint: some are justified, decided case by case) | Count them by reading |
| Testing Library (`@testing-library/react`, `user-event`, `jest-dom`) and its lint rules | **Installed**; the jsdom project loads `src/test/testingLibrarySetup.ts` (jest-dom matchers, cleanup after each test) | — |
| Coverage (`@vitest/coverage-v8`) | **Installed**: `npx vitest run --coverage --coverage.include='<source glob>' <test files>` | — |
| Codemod (`npm run test:unit:codemod -- <files> [--write]`, `scripts/unit-codemod.mjs`) | **In**. Turns a colon after a title's ID into a space (the `unit/case-id` fixer, which `eslint --fix` also applies), and privately writes the header's plan line when every ID in the file resolves to its plan; an old-style line is replaced only when it holds just the citation. Without `--write` it reports what it would change and what it can't | Fix the header by hand: pick the plan from the candidates it lists |
| Trace check for unit tests (case IDs against plans) | **In** the status command's private half: header plan keys exist, and each title and `// Covers:` ID is in a plan the header names | — |
| `unstubGlobals`, `unstubEnvs` | **On** | — |
| `expect.requireAssertions` | Off until six tests are fixed (review plan §4.5) | `vitest/expect-expect` catches the plain cases |
| Areas moved to Testing Library | `src/renderer/dialogs` (pilot A5-6) | |

Update this table when a tool lands.

## Commands

| Purpose | Command |
| --- | --- |
| List test files (default config) | `npx vitest list --filesOnly` (add `--json` for JSON; `--config config/vitest.engines.config.ts` for the engine suites) |
| Status of files | `npm run test:unit:status -- <file> … --table` (`--all` for the suite; `--results <vitest json>` to include a run; `--baseline <jsonl>` to diff; `--no-types` to skip the type check, about a minute). Name all of a batch's files in one call: the type check runs once per call. Exit 1 when a file is `fix`. To pass a list of files held in a variable, use an array and `"${F[@]}"`, which works the same in bash (Linux) and zsh (the macOS default); a plain `$F` splits into words in bash but not in zsh |
| Mechanical fixes | `npm run test:unit:lint-fix -- --area "<area>"` (or `-- <file> …`), from the repository root on a clean tree: the codemod and `eslint --fix` a few files at a time, a retry with the meaning-changing fixes off for files that break, the strict comparisons, and a final type check; it puts back every file whose types or tests break and commits twice. For one or two files by hand: `npm run test:unit:codemod -- <file> … --write`, then `npx eslint --fix --rule '{"vitest/prefer-called-exactly-once-with":"off"}' <file> …` (a plugin bug crashes that rule's fix), then the type check and the tests |
| Context for requirement statements | `npm run test:unit:requirements -- <file> …`: one JSON line per traced test, large for a big file, so summarise it with a short script. In each case's plan `row`, the first cell is the file the plan names: that file owns the ID in its title, and other files cite it on a `Covers:` line |
| Run one file or area | `npx vitest run --maxWorkers=2 <path>` |
| Run one test | `npx vitest run --maxWorkers=2 <file> -t "<title text>"` |
| Repeat a file to check for a flake | `for i in 1 2 3 4 5; do npx vitest run --maxWorkers=2 --sequence.shuffle <file> \|\| break; done` (Vitest 3.2 has no `--repeat`; the loop works in bash and zsh) |
| Lint files | `npx eslint <files>` (zero warnings when done) |
| Type check | `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck`. It checks the whole project (about 45 s); there is no per-file form, so grep its output for the files you touched. Node's default heap runs out of memory. `src/` test files are included; `scripts/**/*.test.mjs` are not |
| Engine suites | `npm run test:engines -- --if-changed [engine]` (see `AGENTS.md`, Source engines) |
| Full unit run (gates only) | `npm test -- --maxWorkers=4` |
| Order check (gates only) | `npx vitest run --maxWorkers=4 --sequence.shuffle` |

## Guardrails — follow exactly

- **One heavy test job at a time on this machine.** Never run test suites in parallel across agents. Vitest `--maxWorkers=2` for focused runs, 4 only for a full run. A mutation run is a heavy job.
- **Type-check the end state, not only each step.** After a scripted change to many files, run `npm run typecheck` once more on the final tree and put back any file it names (`test:unit:lint-fix` does). In B.1, step checks passed while 131 files kept a `vi.mock(import('…'), factory)` whose factory returns only part of the module, a type error. `prefer-import-in-mock` now warns without fixing: convert such a mock by hand in review, with a factory of the module's type (`async (importOriginal) => ({ ...await importOriginal(), … })`) or a fake whose values match the real types.
- **A run with no report is not a pass.** A Vitest worker that runs out of memory ends the run with `ERR_IPC_CHANNEL_CLOSED` and writes no `--reporter=json` file, even when the files that did run passed. A script that reads the report must count a missing one as a failure: run files in groups (30 is about right), split a group that gives no report, and treat a single file that still gives none as broken. Some renderer files run out of memory on their own (seen in B.1, 2026-12-22).
- **Never run the full unit suite during a review or resolve batch.** Run only the files created or changed. The full run and the shuffle run happen at the review's gates.
- **Review and resolve batches run in a worktree**; other agents edit the main checkout. A fresh worktree needs `npm run runtime:tarball` before any test that starts the runtime. Writing tests as part of feature work (Workflow A) happens wherever the feature work does.
- **Shared checkout:** stage only files you changed.
- **No real user data.** Tests never read or write the user's real files, folders or settings, even read-only.
- **Never take over the screen:** no test shows or focuses a window or enters fullscreen.
- **Evidence** (logs, mutation reports, coverage reports) is local only; never commit it. Only the summarized records go in the register.
- **A few git-touching tests** assume a clean repository and can fail on local modifications; that is environmental, not a finding.
- **Naming:** files by subject, never by phase, round, gap or fix.

## Case-ID grammar

- **Unit and integration IDs:** `T-U-<nn>` / `T-I-<nn>` (legacy short form) or `T-U-<phase>.<sub>.<nn>` / `T-I-<phase>.<sub>.<nn>`. The phase is written as the phase docs write it and may carry a letter (`5B`, `3b`, `21a`); a sub may carry a letter prefix (`12.D2.05`, `12.1.W1.01`), and the last part a letter suffix where the plan defines one (`3.3.30b`). `AUX-<phase>.<sub>.<nn>` (auxiliary evidence) is also valid.
- Regex: `^(T-[UI]-(\d{2,3}|[0-9]+[A-Za-z]?(\.[A-Z]?\d+){2,}[a-z]?)|AUX-[0-9][0-9A-Za-z.]*)\s+\S` (the `unit/case-id` lint rule, `scripts/eslint-rules/unit-test-calls.mjs`)
- **New cases use the phase-qualified form**, except when continuing a plan that uses short IDs.
- **Short IDs are not unique**; they mean something only through the file header's plan key.
- **Shapes found on 2026-12-20 that the review resolves:** a colon after the ID (`T-U-030: …`, about 1,700 titles) becomes a space; paired IDs (`T-U-031/032`) become a title ID plus `// Covers:`; `REQ-<n>` as a title (92), `T-S-` (28), `A-U-` (15), `C-<n>` (9) and `T-E-` (9) in unit titles are checked against their plans (*Plan fix* or *Wrong layer*).

## The boundary list

What a unit test may replace with a fake, stub or mock. Anything else in the project is tested through, or replaced with a shared fake; a `vi.mock` of it is flagged for review.

| Boundary | Examples | Prefer |
| --- | --- | --- |
| Electron | `electron`, `electron-updater` | A shared Electron fake when one exists; otherwise a typed module mock |
| File system | `fs`, `node:fs/promises`, `chokidar` | A real temp folder (`mkdtemp`), removed after the test |
| Processes and terminals | `child_process`, `node-pty` | A typed mock, or the project's fake runtime where one exists |
| Network | `http`, `fetch`, model provider SDKs (`@earendil-works/pi-ai/*`) | The fake model server (`src/test/piHarness/fakeOpenAi.ts`) or a local test server |
| Time | `Date`, timers | `vi.useFakeTimers()` |
| Browser-only rendering | `@xterm/*`, `pdfjs-dist` | A typed module mock (jsdom can't render them) |
| Error reporting | `@sentry/electron/*` | A typed module mock |
| Logging | `src/main/logger`, `src/renderer/lib/logger` | A shared silent logger; mocked in about 300 files today, so one setup-level stub is a candidate fix |
| Process-edge project modules (confirmed in pilot batch A5-3) | `src/main/windowRegistry` (Electron windows); `src/main/runtime/runtimeManager` (the runtime process); `src/main/ipc/terminal` (terminals only come from a PTY); `src/main/browser/agentBrowser` (a separate browser process); `src/main/webSecurity` (only configures Electron sessions); `src/main/browserRoute` (picks a store and a route through a server); `src/main/serve/joinedWallpapers` (reads from a joined server) | A typed module mock with the reason in the header, until a shared fake exists. For the runtime, build its file host from the real `src/runtime/capabilities/file.ts` over a temp folder (`src/main/ipc/gitSkillsMirror.test.ts`) |
| Project modules that start servers or copy through the runtime (pilot A5-5, A5-7) | `src/agent/main/codingManager` (starts agent processes); `src/main/extensions/workspaceHostApi` (starts an HTTP listener); `src/main/extensions/extensionHostReverse` (the worker-host claim registry); `src/skills/main/skillsMirror` (copies skills through the runtime's file host) | A typed module mock with the reason in the header; `shared/brand` through the house helper `swappedBrandModule` |
| Project modules that only hold app state (pilot A5-3) | `src/main/interrupts/ipcInterrupts` (holds the app's store and registers IPC); `src/main/workspaceManager` (a workspace only enters it by being opened through the app) | Hand out the real module's store from the fake (`src/main/ipc/agentHookEvents.test.ts`); for `workspaceManager`, a minimal typed fake until the shared one exists |

**Temp folders and path rules.** `pathValidation` allows the system temp folder, so a test that proves a path *outside* the allowed folders is refused must point `os.tmpdir` somewhere else for that test (`vi.spyOn(os, 'tmpdir')`, as `src/main/ipc/clickedFiles.test.ts` does). Resolve temp roots with `fs.realpathSync` where grants compare paths: macOS links `/var` to `/private/var`.

**Shared fakes the pilot calls for** (not yet written; a finding until they are): a runtime file host over a temp folder, a `workspaceManager` fake, a `./terminal` registry fake, a `windowRegistry` fake that real `windowPanels` can use (it needs `getWindowType`, and a `getWindow` that returns a window, or the panels are dropped), and an Electron `app.getPath` helper that points userData at a temp folder.

**State files written later.** Real stores built on `jsonStateFile` save on a timer, so a write can land in the next test's temp folder. Use fake timers, or flush the store (`store.flushSync()`), before the folder is removed; a write already in flight can still land after `afterEach`, so give each test its own temp folder and remove them all in `afterAll`. Stores that read under a workspace root (`workspaceConfigStore`) read the real disk there, so test roots live in the test's temp folder, never `/repo`. To make a window stop reporting without firing panel-removed events, take it out of the window registry fake; clearing its report closes its pages.

**Harness files** (`*.harness.test.ts`, pilot A5-7): they start a real agent process with a scripted model and run in seconds, so remove mocks one at a time and run after each.
- Run the real actor store (`initializeProcess` in `beforeAll`; `registerPi` and `bind` per test): a faked store that returns one agent for every session makes every "who did it" assertion vacuous.
- Break at three layers: the host operation, the reverse API's caller resolution, and the in-agent tool.
- Check `getActivePiPids()` is empty after each test, and the temp folder is removed.
- The window fake needs `isFocused` and `isDestroyed` for the real notifications subscriber. With the real logger, spy `log.error` and `log.warn` in `beforeEach` for one run: a swallowed error shows up there.

**Typed fakes.** Type a fake of a project module with `satisfies Pick<Real, '…'>` before any cast: a `{}` fake hides a missing method that throws at run time and may be swallowed and logged. Before dropping an assertion that looks vacuous, check the Requirements: it may be one (a `.seen` file not written is REQ-006 AC8). After `eslint --fix`, check for imports it left unused (`consistent-test-it` turns `it` into `test`).

**Component tests with Testing Library** (pattern from the dialogs, pilot A5-6):
- `render(<X />)` inside each test, never in `beforeEach`. Seed stores before rendering; wrap store changes and IPC pushes after rendering in `act(() => …)`.
- Queries through `screen`, by role and name first. Async: `await expect(screen.findByRole(…)).resolves.toBeVisible()` (the lint rule flags `expect(await screen.findBy…)`). `getByTitle` or `getByPlaceholderText` only for a control with no label, which is a finding.
- Interaction through `const user = userEvent.setup()`.
- Boundary: `vi.stubGlobal('electronAPI', api)` with `vi.fn<Window['electronAPI']['x']>()` per method; real stores, reset with `setState(initial, true)` after each test. `runAction` (it opens terminals and windows) may be faked with the reason in the header.
- Work that starts after a workspace sync (board and map requests): `await vi.waitFor(() => expect(api.x).toHaveBeenCalledExactlyOnceWith(…))` before answering.
- **Fake timers:** Testing Library only steps fake timers when a global `jest` exists, so `user.click` hangs under plain `vi.useFakeTimers()`. Use `vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) })` and `userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })`, until the shared helper exists (UNIT-016).
- A transient notice is checked by rendering `TransientNoticeHost` beside the component.
- A design-gap case with no REQ (a DGAP row) is cited in its statement as `Requirement (draft): DGAP-NNN: …`, and confirmed against the entry the row cites in the plan's Design Gaps (its sibling `… Design Gaps.md`, else the one `type: design_gaps` document in the plan's folder); its record is `Requirement: <file:line> DGAP-NNN <hash>`, and a change to the entry flags the test.
- Importing `@testing-library/react` into a file turns its lint rules on for every older test there: move the whole file to Testing Library in its review batch, not one test at a time.
- A component that can draw in the Navigator window gets elements from another realm: check an element's type by tag (`tagName === 'INPUT'`), never `instanceof`.

**Fakes and guards (from the terminal batch).**
- A fake Electron window must keep its `webContents.on` listeners and fire `destroyed` after `closed`: modules keep windows in module-level registries, and a fake that drops listeners leaks one test's window into the next (UNIT-032).
- A guard that runs alongside a clean-up (a shutdown flag next to cleared records) needs an assertion only the guard controls (the log, the replay, the session), or removing the guard still passes.
- Anything kept per window or per key needs a two-window case: one window's release or close must leave the other's held.

**Plan and requirement edits (Workflow D).**
- A plan row's requirements are every REQ ID in the row up to the next case ID, notes included: never write another document's REQ ID ("was S2 REQ-006", "Phase 2 REQ-047") in a row's note text; name the document in words instead.
- Before amending a requirement to match the code, check every path into the behavior (the app's Settings, the command line, the agent tools), not only the one the test drives; a path that behaves differently is a product question, not a wording choice.
- Every case ID in a title needs a statement (lint), so dropping a statement means dropping the ID, and retiring its plan row.
- Wrapping tests in a new `describe` makes `vitest/consistent-test-it` want `it`: run `eslint --fix` after.
- `git stash` is shared by every worktree of the repository: to compare against a baseline, copy files aside instead.

**Hand break-its by script.** For many break-its in one file, a small script that applies each source change, runs the file, records caught or survived and restores the source saves time. Re-read each survivor's change: a change that didn't apply shows up as a false survivor. Record every test that fails under each change, and list the tests that never failed under any: each of those is a gap or an equivalent to explain. Reject a change that fails every test in the file (a crash proves nothing about any one test; re-target it) and a change that leaves the source text unchanged. Where a guard and a `disabled` attribute cover the same case, break them together. Don't build a scripted text edit from text read before an `eslint --fix`; read the file again first.

**Waiting on background work.** Wait on the job's own completion notice or its process ID. Never loop on `pgrep -f <name>` when the waiting command itself contains `<name>`: it matches itself and never ends.

**Most mocked project modules on 2026-12-20** (a `vi.mock` of each is a review flag): `workspaceManager` (103 files), `terminalRegistry` (96), `appStore` (64), `actorStore` (58), `windowPanels` (54), `settingsFile` (40), `codingManager` (35), `ipcInterrupts` (34). About 2,850 of the suite's ~3,200 `vi.mock` calls target project modules rather than boundaries. A shared fake for the most-mocked ones is the usual fix.

## Shared fakes and harnesses

| What | Where | Use for |
| --- | --- | --- |
| Agent runtime harness, fake model server | `src/test/piHarness/` (`harness.ts`, `fakeOpenAi.ts`, `fauxExtension.ts`, `dialogExtension.ts`, `src/test/piHarness/fixtures/`) | `*.harness.test.ts`: the agent runtime with a scripted model |
| Team harness | `src/agent/main/teamHarness.test-support.ts` | Multi-agent team tests |
| Served folder | `src/test/serveHarness/servedFolder.ts` | Server and joining tests |
| Drag harness | `src/renderer/drag/__tests__/` (`harness.tsx`, `dockHarness.tsx`, `setup.ts`) | Drag and drop through real React trees |
| Runtime test support | `src/main/runtime/test-support/` | Runtime transport tests |
| Renderer test support | `src/agent/renderer/test-support/`, `src/agent/renderer/voice/test-support/` | Agent panel and voice renderer tests |
| Fixtures | `src/main/__fixtures__/`, `src/shared/__fixtures__/`, `src/main/extensions/__fixtures__/`, `src/renderer/kanban/fixtures.test-support.ts`, `src/renderer/map/fixtures.test-support.ts` | Test data, never real user data |
| Test servers | `src/main/externalTools/testServers/` | External tool tests |
| Stubs (by alias, all tests) | `src/test/electronLogStub.ts`, `src/test/piTuiStub.ts` | Applied by the config |
| Write-worker faults | `src/test/writeWorkerHarness.ts`, `sourceWriteWorkerFaults.ts`, `sourceWriteKilled.ts`, `writesAtQuitHarness.ts` | Safe-write failure cases |

A new shared fake lives beside the module it fakes as `<module>.fake.ts` (or in `src/test/` when it spans areas), has its own tests showing it behaves like the real module, and is added to this table.

## Areas

Review batches follow these areas, so one batch covers related code:

`src/main/serve` + `src/main/runtime` + `src/runtime` (server and joining) · `src/main/ipc` · `src/main/extensions` + `src/main/extensionData` · `src/main/sources` + `src/main/actions` (only the files `npm test` runs; the engine suites are the last batch) · `src/main/workspaceModel` + workspace files in `src/main` · the rest of `src/main` · `src/agent/main` · `src/agent/renderer` + `src/agent/extensions` · `src/renderer/stores` · `src/renderer/lib` · `src/renderer/panels` + `canvas` + `shells` · the rest of `src/renderer` · `src/shared` + `src/preload` + `src/cli` · `scripts`.

## Break-its and mutation

- **Mutation in every batch** (widened after the pilot measured it, batch A5-8): Stryker took 23–36 seconds for four IPC sources and 85–207 tests, and found 185 survivors in code the reviewed, hand-broken tests reached. Run it per source file during the review (`npx stryker run <config> --mutate <source> --force`, about 6–16 seconds), not only at the end, and close every survivor with a test or an equivalent reason before the batch is recorded. For a component area, time the first run before relying on it (jsdom is slower).
- **What survivors point at** (A5-8): fakes that drive two fields from one state, ignore an argument or record none; a caller that always has a window; a guard masked by a later check (build the input that passes every other check); boundary values (exactly the limit); IPC arguments that aren't text or lists that aren't arrays; refusal-only tests with no positive control; cache keys. Don't kill a mutant with a test that only pins a log string or an internal detail: call it equivalent, with the reason.
- **Risky areas, first in line for mutation:** server and joining (`src/main/serve`, `src/main/runtime`, `src/runtime`), safe writes (`src/main/sources/{fileSafety,safeWrite,hold}.ts`, already in `scripts/mutation/core.conf.json`), IPC (`src/main/ipc`), and the agent runtime (`src/agent/main`). The source engines keep their own configs in `scripts/mutation/`, re-run in their batch.
- **A mutation batch:** a Stryker config for the batch, on the pattern of `scripts/mutation/core.conf.json`. `mutate` lists the batch's source files; its Vitest config spreads `vitest.config.ts` (for the aliases and setup files) and sets `test.projects: testProjects(<batch test files>, ['**/node_modules/**'])`, imported from `vitest.config.ts`. A root `include` alone doesn't narrow the run: the base config's projects bring their own (see `config/vitest.engines.config.ts`). Run `npx stryker run <config> --force` (concurrency 6, `timeoutMS` 30000, as the engine configs). Keep the config only if the area will be re-run; the report is local evidence.
- **Break-its by hand** still prove the tests a review rewrote, where mutation can't reach (a renamed behavior, a removed call across files): tests the review changed or wrote, tests the smells flag, and tests the reviewer doubts. A file whose tests all conform on review rests on the review.
- **Record formats:** `register-template.md`.

## Vitest settings the suite relies on

- `restoreMocks: true`: restores spies to their original implementations before each test. In Vitest 3 it also affects automocked modules; Vitest 4 stops that. Don't rely on mock state from another test.
- `unstubGlobals: true`, `unstubEnvs: true`: stubs from `vi.stubGlobal` and `vi.stubEnv` are undone before each test. A stub every test in a file needs is set in `beforeEach`, not `beforeAll`.
- `test.projects`: `node` runs `.test.ts`/`.test.mjs`, `jsdom` runs `.test.tsx`. `vitest.config.ts` exports `include`, `exclude` and `testProjects(include, exclude)`; a config built on it narrows the run with `testProjects()`, because a root `include` is added to each project's own, not used instead of it.
- `expect(value, message)`: Vitest supports a custom message as the second argument.
- Upgrading past Vitest 3: v4 removes `environmentMatchGlobs` and the third-argument options object; v5 makes `clearMocks` the default and fails un-awaited `resolves`/`rejects`.
