# Alignment check

Run this for every test written (Workflow A) or reviewed (Workflow B). Rule details are
in `standard.md`; project specifics in the profile.

## A. Documentation — does it follow the standard?

- **A1. Header.** The file starts with the header block: feature and scope, phase,
  requirement IDs, Test Plan key and section. Without a plan, check the issue annotation
  or a justified `NO-TRACE:` line. Header lint also accepts paths during sub-phase A.
- **A2. Title.** Starts with a valid case ID (profile grammar) followed by the
  user-observable behavior, in present tense.
- **A3. ID exists.** For a plan-backed test, the ID resolves through the header key. Additional IDs the
  test covers are in a `covers` annotation, not stacked in the title.
- **A4. Right kind of ID.** Unit (`T-U-`) or manual (`T-M-`) IDs in an E2E title, and
  IDs that don't fit the grammar, are resolved: either the plan is corrected (*Plan
  fix*) or the test is in the wrong layer (*Wrong layer*).
- **A5. Requirement and test mechanics.** Check each EARS-style annotation for one
  requirement and one `shall`. For a generated variant, check the statements against
  that variant’s assertions.
  Select elements with test IDs. Every positional locator or fixed sleep has a line-level
  reason. Explicit time limits use named constants, setup belongs in hooks or fixtures,
  and the test ends with an assertion.
- **A6. Lints clean.** Run the project status command on the file for scripted conformance. A warning is either fixed or, where the rule is wrong for this line,
  suppressed on that line with the reason
  (`// eslint-disable-next-line playwright/no-wait-for-timeout -- <why>`). Lint
  findings are input to the B checks, not a substitute: `expect-expect` passing does
  not mean the assertion proves the objective.

## B. Objective — does the test prove what it claims?

- **B1. Name the objective** from the requirement annotation. Confirm or correct it
  against the observed behavior and the acceptance criterion when available. If
  you can't, that is a documentation finding.
- **B2. The assertions prove it.** The final assertion checks the outcome the
  requirement names, not merely that setup succeeded or that no error was thrown — and
  it is in the test body, not hidden inside a helper.
- **B3. It would fail if the feature broke.** Imagine the behavior removed or inverted:
  would an assertion catch it? Watch for vacuous passes:
  - a negative assertion (`toHaveCount(0)`, `not.toBeVisible()`) checked before
    anything had a chance to appear — wait for a positive signal first;
  - an assertion on state the test itself set through the harness;
  - a poll whose condition is already true before the act;
  - a `try/catch` or `.catch(() => {})` that swallows the failure;
  - a "restart" or "after quit" test whose app is killed, not quit, so nothing the
    app saves on quit ever runs — check how the fixture closes the app and that the
    quit really completes (clean exit code).
  In Workflow A, demonstrate it by breaking the behavior and seeing the test fail.
  In the fresh traceability review, also run break-its for flagged tests, changed
  bodies, tests changed by the review, and doubts the reviewer identifies. Record
  the break-it and the requirement hash in the register using standard §3.
- **B4. The user path.** When the objective is a gesture (shortcut, click, drag,
  typing), the act goes through that gesture, not a harness call that skips it. The
  harness is for arranging state.
- **B5. Failure and edge paths.** The main failure/edge case the requirement names is
  covered at the lowest layer that can prove it — in this file if only the running app
  shows it, otherwise in a unit/integration test. If it isn't covered anywhere, record
  it.
- **B6. Right layer.** If nothing in the test needs the running app, it belongs in a
  unit/integration test.
- **B7. Not a duplicate.** If the same behavior is already proven at a lower layer and
  this test adds nothing that only the running app shows, say so. (A recommendation for
  the user, not something to delete in review.)
- **B8. Stable and isolated.** Each test starts from its own profile and data, never
  from what an earlier test left behind (shared state can hide real bugs as well as
  cause flakes). No uncommented sleeps, no dependence on test order, no dependence on
  wall-clock speed or OS focus beyond what the objective requires. If the test is known
  to flake, the cause is diagnosed (flake policy in `standard.md`).
  **It never takes over the screen** (standard §4): no window shown, raised or
  activated by the test or its fixture in the default run; focus is simulated with the
  profile's helper. Only a test whose objective is real OS focus holds the screen, and
  it is in the `@focus` tier. A default-run test that shows or focuses a window is a
  small test fix — apply it.
- **B9. Readable on its own.** No conditionals in the test body; a multi-step journey
  uses named `test.step`s; several inputs are separate generated tests, not a loop
  inside one test.

## C. Match — does the documentation describe what the test really does?

- **C1. Same behavior.** The requirement annotation, title and any plan case describe the behavior the steps
  exercise: nothing claimed that isn't checked, nothing significant checked that isn't
  claimed.
- **C2. When they differ, decide which is right.** If the test is right, fix the title
  or header (*Doc fix*), or record a *Plan fix* if the plan is wrong. If the
  documentation is right, fix the test (*Test fix*).

## Verdicts

Give each test exactly one — the most serious that applies. Anything the review does
not fix on the spot becomes a finding (`finding-template.md`) with a recommendation, and
the test's register row points to it.

| Verdict | Meaning | Action in Workflow B |
|---|---|---|
| **Conforms** | A, B and C all pass | None |
| **Doc fix** | Test is right; its header, title, ID placement or comments aren't | Apply |
| **Test fix** | Documentation is right; the test doesn't fully prove it | Apply if small and local, then verify; otherwise a finding |
| **Plan fix** | The Test Plan or Requirements doc is wrong or missing the case | Finding; the plan is edited only in Resolve, after a decision |
| **Wrong layer** | Belongs in unit/integration (B6) | Finding |
| **Duplicate** | Already proven by a lower-level test and adds nothing only the app shows (B7) | Finding |
| **Untraceable** | No requirement can be found | Finding; `NO-TRACE:` only if it is a deliberate repro or contract test |
| **Product question** | The review exposes a possible app bug, or the intended behavior is unclear | Finding; app code is changed only in Resolve, after a decision |
| **Flake** | Fails intermittently (B8) | Finding with the diagnosis |
