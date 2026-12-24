# AGENTS.md

Guidance for coding agents (Claude Code, Codex, Kilo and others) working on CoOperate's
code. This is the one copy: `CLAUDE.md` beside it is a link to this file. Edit here.

## What CoOperate Is

CoOperate is a desktop workspace for knowledge work with agents: windows of editors,
terminals, browsers, agent chats, boards, maps, documents, artifacts and extensions, arranged
on infinite zoomable canvases or as plain tabs (tabs-only must work fully without a canvas).
The built-in agent is Pi; users only ever see it called "the
agent". Workspaces can be local or live on a server that other computers join (the
Always-On Server).

This is a permanent fork of `0-AI-UG/cate` with no upstream sync. Some code ids, such as
the `cateAgent` panel type, keep the old name; user-facing text says CoOperate, and the
terminal command is `cooperate`. Electron + React 18 + TypeScript, Tailwind, zustand,
electron-vite.

## Before You Code

Follow the **karpathy-guidelines** skill, `.agents/skills/karpathy-guidelines/SKILL.md`: surface
assumptions, keep it simple, make surgical changes, and define how you will verify success
before you start.

**Tests first.** For each change, write the tests before the code: unit tests beside the
code and integration tests where parts meet (using the **unit-tests** skill), and E2E tests
(using the **e2e-tests** skill) for what the user sees. Take the cases from what the change
must do, and cover failure and edge cases as well as normal use. Run them and watch them
fail for the right reason, then write the code until they pass. A bug fix starts with a
test that reproduces the bug.

## Commands

Run from the repository root. This fork uses npm.

```bash
npm install              # first time, then:
npm run runtime:tarball  # after changing anything under src/runtime/ (and in a fresh worktree)
npm run dev              # dev app with hot reload; logs to .dev-logs/<ts>-<pid>/native.jsonl
npm run build            # production build into dist/
npm run typecheck        # tsc for src and e2e/
npm run lint             # eslint, including the i18n, brand and e2e rules
npm run lint:i18n-ceilings
npx vitest run --maxWorkers=2 <path>     # one area of unit tests
npx playwright test e2e/<file>.spec.ts   # one E2E spec
```

- **One heavy test job at a time.** Vitest `--maxWorkers=2` for focused runs,
  4 for a full run (`npm test -- --maxWorkers=4`). Run only the specs and tests you touched; the full E2E suite is
  run only when a whole program of work is done, never per change.
- Unit tests sit beside the code (`*.test.ts(x)`). A few git-touching tests assume a clean
  repo and can fail on local modifications; that is environmental.
- Area suites: `npm run test:always-on` / `test:e2e:always-on` (server and joining),
  `test:workers`, and the source-engine commands below.

## Checking UI Work in the Running App

Part of finishing any change that affects what the app shows: see it in the real app
yourself before reporting it done. Don't wait to be asked; unit tests don't show what a
person sees. Use `scripts/app-driver.mjs` (run it with no command for usage):

- **While working: your own copy.** `npm run build`, then `node scripts/app-driver.mjs start`.
  This launches a separate instance (own profile, scratch workspace, off-screen) that shares
  the user's provider sign-ins (never copied: a renewal in a copy would sign the user's app
  out), so Pi runs on real models. Drive it with `pi "<prompt>"` (waits for the turn to end),
  `click` / `fill` / `press`, `eval`, and look with `shot <file.png> [--selector CSS]`, then
  open the PNG and compare it with the design. After rebuilding, `reload` (renderer) or
  `stop` + `start` (main process). Keep real Pi prompts short and only when the change
  affects what Pi produces. `stop` when done.
- **Server work:** `start --serve` and `start --join` launch a server copy and a joining copy
  beside the own one; add `--as serve|join|own` to any command to aim it.
- **At the end: a spot check.** `--live` on `shot`, `eval` or `status` looks at a running dev
  build of the user's (read-only; it refuses to click or type). A rebuild of `dist/` reaches
  that dev build on its next window reload, so mention it when you rebuild. The user's daily
  app is the `/Applications` build and is not affected.
- Never enter macOS fullscreen, and never show or focus a window, from a script or test.
- Screenshots and logs are local evidence only: don't commit them, delete them when done.

## Repository Layout

- `src/`: the app's source, one folder per process or part (`main/`, `preload/`, `renderer/`,
  `shared/`, `agent/`, `runtime/`, `cli/` and others). The renderer's entry page is
  `src/renderer/index.html`, the native helpers are in `src/native/`, and the shared test
  helpers and test data are in `src/test/` and `src/test/fixtures/`.
- `e2e/`: the Playwright tests and their fixtures.
- `scripts/`: build, packaging, checks and the app driver; the project's ESLint rules and
  their ceilings in `scripts/eslint-rules/`, and the engine mutation suite in
  `scripts/mutation/`.
- `config/`: configs that are only loaded by explicit path (`--config`, `-p`).
- `resources/`: what the app ships or the build reads: the brand registry and marks in
  `resources/brand/`, images in `resources/assets/`, the bundled skills in
  `resources/skills/` and the hand-kept license texts in `resources/licenses/`.
- `build/`: electron-builder's build resources (entitlements and icons).
- `vendor/`: patched third-party packages the build installs.
- `docs/`: public documents, such as the contributor license agreements.
- `.github/`: workflows, and the issue and pull request templates.
- `.agents/skills/`: the contributor skills; `.claude/skills` is a link to it, where Claude
  Code looks.

The configs at the root are there because their tools look for them there, without a path:
`vitest.config.ts` (Vitest), `playwright.config.ts` (Playwright), `electron.vite.config.ts`
(electron-vite), `electron-builder.cjs` (electron-builder), and `tailwind.config.ts` and
`postcss.config.js` (Tailwind and PostCSS). A new file or folder goes in one of the folders
above, never at the root, unless its tool requires the root.

## Architecture

### Processes

- **Main** (`src/main/`): windows, IPC handlers, workspaces, services (boards, maps,
  artifacts, extensions, browser, search, context, voice), and the server/joining side.
- **Preload** (`src/preload/`): the bridge exposing IPC to the renderer.
- **Renderer** (`src/renderer/`): the React UI. Stores in `src/renderer/stores/` (zustand;
  `src/renderer/stores/appStore/` is split into slices; `canvasStore` and `dockStore` are
  per canvas / per window via context).
- **Runtime daemon** (`src/runtime/`, built by esbuild into `cate-runtime`, no Electron):
  owns a workspace's files, terminals, search and Pi processes, and speaks LF-JSON over
  stdio. It runs as a local child process, on a server over SSH, or inside WSL.
  `src/main/runtime/runtimeManager.ts` connects local and remote workspaces through the
  same pipeline.
- **Pi agent** (`src/agent/`): `src/agent/main/codingManager.ts` runs one Pi session per panel
  through the runtime; `install*.ts` add CoOperate's tools to Pi. Chats are data kept
  separate from the window that shows them.
- **CLI** (`src/cli/workspaceCli.ts`, shipped as `cooperate`): a client of the per-workspace
  loopback API injected into CoOperate terminals, used by agents to drive panels, browsers,
  boards and maps.
- **Extensions** (`src/main/extensions/`, `src/main/extensionData/`, `src/extension-kit/`):
  isolated webviews served by an extension server, calling `cate.*` host methods.

IPC channels: `src/shared/ipc-channels.ts`. Shared types: `src/shared/types.ts`. Panel
definitions: `src/shared/panels.ts`; renderer components: `src/renderer/panels/registry.ts`.
`PanelType` code ids (`cateAgent` is shown as "Agent") differ from UI labels.

### Server and joined workspaces

A server app (`src/main/serve/`) holds workspaces; other computers join it and act as
screens. The workspace's canvas layout lives in the server's main
(`src/main/workspaceModel/model.ts`): screens send intents (`src/shared/layoutIntents.ts`),
which are applied in order, numbered, saved to `workspace.json`, and sent to every view.
`joined*.ts` is the joining side, `*Served.ts` the server's side of each feature.

Two rules for anything new:

- **Workspace data goes through the runtime/server**, never the local file system, so the
  feature works in a remote or joined workspace. `npm run lint` checks it (`scripts/workspace-data-guard.mjs`): a new local-only branch
  (`isLocalLocator`, or `localFolderOf` from `src/main/workspaceFolder.ts`, which wraps it) or
  a new node `fs` import in `src/main` fails, unless it is listed in
  `scripts/eslint-rules/workspace-data-exceptions.json` — a local-only branch with why it is local by
  nature (the system file picker, Show in Finder / File Explorer, …), an fs import under its
  file's ceiling, which only goes down (`--update`). The data paths it names may have no
  `isLocalLocator`; their `localFolderOf` calls are listed one by one (`dataPathLocalFolders`),
  each reached only after the workspace's server was asked.
- **Compatibility is decided by versioned contracts, never by release versions**:
  `RUNTIME_PROTOCOL_VERSION` (`src/runtime/protocol.ts`, `src/main/runtime/runtimeContract.ts`)
  and the join contract (`src/main/serve/joinContract.ts`). Additions are features the other
  side may ignore; only a breaking change raises a version.

### Canvas, windows and persistence

- Canvas positions are canvas-space, converted with `canvasToView()` / `viewToCanvas()` in
  `src/renderer/lib/canvas/coordinates.ts`. Gestures: `useCanvasInteraction`,
  `useCanvasNodeDrag`, `useNodeResize`.
- Every panel renders through `PanelHost` (`src/renderer/panels/PanelHost.tsx`), either in a
  `CanvasNode` on a canvas or in a dock zone (`src/renderer/docking/`). Detached windows are
  dock windows (`src/renderer/shells/DockWindowShell.tsx`).
- App state is hand-editable JSON under `userData` (no electron-store): `settingsFile.ts`,
  and `jsonStateFile.ts` / `jsonStateStore.ts` for the rest. Per-workspace state is in
  `<project>/.cooperate/` (`workspace.json`, `session.json`, boards, agent profile). Provider
  credentials are global in `userData/pi-agent/auth.json`.

## Rules for Code and UI Text

- **Messages come from the translation files.** Main, shared, CLI, preload, runtime and
  agent-pack code (and renderer `.ts` helpers) never hard-code messages. The
  `no-hardcoded-message` rule always runs; `npm run lint:i18n-ceilings` must pass, and the
  per-file ceilings in `scripts/eslint-rules/i18n-message-ceilings.json` only go down (migrate
  strings, then `node scripts/i18n-literal-ceilings.mjs --update`). Never raise one.
- **UI text** says "CoOperate" (via `{{appName}}` in locale files), "the agent" (never Pi),
  and "extension" for what the agent builds. Brand names in code are checked by the
  `brand/no-hardcoded-brand` lint rule and `npm run brand:residue`.
- **Name files and tests by subject**, never by round, gap or fix number.
- **Tests never use the user's real files**, even read-only.
- **The in-app agent changes extensions and artifacts only**, never this source tree.

## Unit Tests (Vitest)

Whenever you write, change, review or fix a unit, integration or harness test, follow the
**unit-tests** skill, `.agents/skills/unit-tests/SKILL.md`. Read its project profile first,
`.agents/skills/common/unit-tests.project.md`: commands, the boundary list, the shared fakes, the
case-ID grammar, which review tools exist yet, and the rules for running tests on this machine.

- **Test behavior, not implementation**: drive the unit through its public interface and
  assert what a caller could observe. Mock only what the profile's boundary list names;
  test through other project modules or use a shared fake. The standard is
  `.agents/skills/unit-tests/references/standard.md`.
- **A traced test** starts its title with its Test Plan case ID and carries a
  `// Requirement:` statement; a file with untraced tests has a `// NO-TRACE:` header line.
- **See it fail for the right reason** before writing the code, and break the behavior to
  prove a changed test can fail.
- **One case ID per test**: never reuse an ID another test or `describe` has; the status
  command reports repeats.
- **Before you finish**: run only the files you touched (`npx vitest run --maxWorkers=2 <path>`),
  then `npm run test:unit:status -- <files> --table` on them: lint, types, case IDs and what
  still needs review.

## E2E Tests (Playwright, `e2e/`)

Whenever you write, change, review or fix an E2E test, follow the **e2e-tests** skill,
`.agents/skills/e2e-tests/SKILL.md`. Read its project profile first,
`.agents/skills/common/e2e-tests.project.md`: commands, the case-ID grammar, which fixture to use,
and the rules for running tests on this machine.

- **Every spec** starts with a header naming the Phase, REQ ids (or Plan sections, for a Plan with no
  REQ ids) and Test Plan (or a
  `NO-TRACE:` line), and **every test title** starts with one Test Plan case ID. The standard
  is `.agents/skills/e2e-tests/references/standard.md`.
- **Every test states what it proves** in `requirement` annotations, one requirement with one
  "shall" each, for example
  `{ type: 'requirement', description: 'REQ-012: When …, the … shall ….' }`. A test that
  proves several requirements carries several.
- **Select elements with `getByTestId`**, never raw CSS, attribute, class or role selectors;
  add the test ID to the app's element. Existing `getByRole` / `getByLabel` / `getByText`
  locators may stay.
- **Prove a new or changed test can fail**: break the behavior, see the test fail for the
  right reason, restore.
- **Before you finish**: `npx eslint e2e/<file>.spec.ts` (Playwright rules plus the project's
  `e2e/case-id` and `e2e/purpose-header`) and `npm run typecheck` clean for the files you
  touched; run only the specs you changed. `npm run test:e2e:trace` checks titles and headers
  against the Test Plans. Run `npm run test:e2e:status -- <files>` on the specs you touched.
- **Never take over the screen**: no test shows or focuses a window (`show()`,
  `app.focus({ steal: true })`); the user works on the Mac while tests run. Simulate focus with
  `focusHiddenWindow`; a test that needs real OS focus is tagged `@focus` and runs only via
  `npm run test:e2e:focus`.
- **A failing test** leaves a screenshot and a Playwright trace under `test-results/`
  (`npx playwright show-trace <file>`); `E2E_TRACE=0` turns tracing off.

## Source Engine Changes

The source engines rarely change, so their tests are not part of the normal runs:
`npm test`, `npm run test:e2e` and `test:e2e:ci` leave them out. Three commands run them:

- `npm run test:engines [engine]`: each engine's unit suites (listed per engine in
  `scripts/engineTests.mjs`: the engines' tests, the action runner's converted kit suites,
  the sabotage harness, the records connector and the mutation-register checks), then its
  stress corpus. Engines: `core` (the runner), `csv`, `spreadsheet`, `records-file`,
  `markdown-folder`, `document`, `records`.
- `npm run test:engines:gate [engine]`: the gate-only suites, with their own pass record:
  the spreadsheet's pinned public collections and generated variants (about 21 minutes;
  the collections need `node scripts/spreadsheet-collections.mjs` once for the local cache).
  Run them at a phase gate and after an engine library upgrade, not on every change.
- `npm run test:engines:e2e`: the extension-source E2E specs beyond the everyday four
  (`source-connect`, `source-write`, `source-undo`, `source-outside-edits`, which stay in
  the normal E2E run). The list is in `playwright.config.ts`.

Run `npm run test:engines -- --if-changed`, then `npm run test:engines:e2e`, after changing
a source engine, the action runner, file safety or an engine library. `--if-changed` reuses
only passing results for matching code, tests and corpus. At an engine-related gate run
both, with the gate's engines named explicitly for fresh results, and
`npm run test:engines:gate`; run the engine's Stryker config after a change. Keep heavy test
jobs sequential. A new test of an engine or the runner on its own goes in
`scripts/engineTests.mjs`; tests of CoOperate's wiring (registry, safe writes, snapshots and
undo, watcher, IPC, CLI, panels) stay in `npm test`.

After each Stryker run (`npx stryker run scripts/mutation/<engine>.conf.json --force`, as the
configuration says: six at a time and 30 seconds over each test's usual time, so a busy
machine's slow test isn't counted as a caught mutation), use
`node scripts/mutation/checkSurvivors.mjs <engine>` to compare the actual surviving and uncovered
mutations with the reviewed equivalents.

Two more engine commands, run by hand:

- `npm run test:engines:sabotages [filter]` replays POC 2's historical sabotages against
  the engines here (phase 22 REQ-022 c1); every one must be caught or listed as a known
  miss. Run it at an engine gate and after a change to an engine or the action runner.
  `filter` is a format, an extension or sabotage numbers (`1,5,9`).
- `npm run test:engines:timings` is a developer tool: it times opening, reading, writing
  and undoing on 1,000, 10,000 and 100,000-row files, and how long the main thread is held
  (phase 22 INV-17: large files must not freeze the windows). It keeps nothing and gates
  nothing; use it when changing the parse or write workers.

The spreadsheet gate requires 95% on the complete spreadsheet configuration. After the
qualifying report and survivor check pass, run `node scripts/verify-spreadsheet-stability.mjs`.
It records three fresh Stryker replays and twelve runs of the seeded sequences (the only
cases a seed changes) with different replayable seeds in `reports/engines/spreadsheet-stability/` (not committed).
Fix each new fault, add its regression case, and start a new series on the corrected revision.
