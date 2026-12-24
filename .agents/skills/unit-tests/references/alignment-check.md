# Alignment check

Run this for every test written (Workflow A) or reviewed (Workflow B). Rule details are in `standard.md`; project specifics in the profile. Work file by file: the A checks are per file, the B and C checks per test.

## A. Documentation and form: does it follow the standard?

- **A1. Header.** The file starts with the header (standard §4): subject and scope, `Test Plan:` when any test is traced, `NO-TRACE:` with a reason when any test isn't.
- **A2. Title.** States the behavior, in present tense. A traced test starts with a valid case ID (profile grammar); an untraced one has none and its file has `NO-TRACE:`.
- **A3. ID exists and is unique.** A traced test's ID resolves through the header's plan key. Extra IDs are in a `// Covers:` comment, not stacked in the title. No other test or `describe` uses the same ID: a phase-qualified ID is unique in the whole suite, a short ID within its plan. Several tests in one file proving one case share it through a `describe`; tests in other files cite it on a `// Covers:` line (standard §5); tests proving different things get their own cases (*Plan fix*). The status command reports repeats as `duplicate ID`.
- **A4. Right kind of ID.** An E2E (`T-E-`) or manual (`T-M-`) ID in a unit test, or an ID that doesn't fit the grammar, is resolved: the plan is corrected (*Plan fix*) or the test is in the wrong layer (*Wrong layer*).
- **A5. Requirement statement.** A traced test has its `// Requirement:` comment in the EARS template, stating the part of the requirement this test proves.
- **A6. Lints clean.** Run the status command on the file. A warning is fixed, or, where the rule is wrong for that line, disabled on that line with the reason. Lint passing is input to the B checks, not a substitute: `expect-expect` passing does not mean the assertion proves the behavior.

## B. Objective: does the test prove a behavior?

- **B1. Public interface.** The test drives the unit the way the rest of the code does: its exports, its IPC channel, its rendered component. It doesn't reach internals through test-only exports.
- **B2. Outcome, not mechanism.** The assertion that proves the test's objective checks a result a caller could observe: a return value, a thrown error, exposed state, or a message out at a boundary. Call assertions on internal functions (which helper ran, how often, in what order) are a finding unless the call is itself the behavior.
- **B3. Doubles at the boundary.** Every `vi.mock` and stub stands for something on the profile's boundary list, or is justified in the file. A project module mocked in many files is a candidate for a shared fake. Mocks are typed against the real signature. No outside data (real files, home paths, private docs) is read.
- **B4. Refactor-proof.** Imagine the unit's internals rewritten with the same behavior: renamed helpers, a different order of internal calls, a merged module. Would the test still pass? If not, it is a change-detector test.
- **B5. Would fail if broken.** Imagine the behavior removed or inverted: would an assertion catch it? Watch for vacuous passes:
  - an assertion on a value the test itself set up;
  - a mock that returns the expected value, asserted back;
  - a `try/catch` or `.catch(() => {})` that swallows the failure;
  - an un-awaited `expect(…).rejects/resolves`;
  - a negative assertion (`not.toHaveBeenCalled()`) checked before the act could have happened;
  - a loop over an empty list;
  - a test that asserts nothing happened (no record, no call, no notification) with no positive control: pair it with a test, or a row, where the same setup does produce the thing, so the assertion can't pass because the feature is off.
  
  Demonstrate it where the profile's break-it rules call for it: by a mutation run in the risky areas, or by breaking the source by hand elsewhere, and record it (standard and profile record formats).
- **B6. Source-text tests.** A test that reads source as text is resolved: a real guard becomes a lint rule or check script (Wrong layer); the rest become behavior tests or are deleted. The replacing rule must catch everything the test did, including dynamic `import()` and `vi.mock('…')` strings (standard §1).
- **B7. Readable alone.** One behavior per test. Arrange, act and assert can be seen. No logic around assertions. Helpers don't hide the assertion. Values the assertion depends on are visible in the test.
- **B8. Requirement.** For a traced test, the requirement statement matches the requirement and the plan case, and the test proves what the statement says.
- **B9. Normal and failure cases.** The unit's behaviors are covered in normal use and in their failure and edge cases (bad input, missing file, rejection, timeout, empty). Use the area's coverage report to find untested branches. A missing case is recorded.
- **B10. Lean.** A test that repeats another, or proves nothing the others don't, is a *Duplicate*. A test of a trivial pass-through adds maintenance without proof. Splitting a large file doesn't add tests.
- **B11. Isolated.** No state shared between tests or left by an earlier one. Temp folders removed. No real sleeps; time is faked or waited on by signal. No dependence on order. Never shows or focuses a window.

## C. Match: does the documentation describe what the test does?

- **C1. Same behavior.** The title, the requirement statement and the plan case describe the behavior the test exercises: nothing claimed that isn't checked, nothing significant checked that isn't claimed.
- **C2. When they differ, decide which is right.** If the test is right, fix the title or statement (*Doc fix*) or record a *Plan fix*. If the documentation is right, fix the test (*Test fix*).
- **C3. A test carrying a case ID that isn't its case.** If the behavior it proves comes from the Requirements, the plan is missing a case: *Plan fix* (add the case). If it is an implementation guard with no requirement behind it, remove the ID and put the test under `NO-TRACE:` (*Doc fix*).

## Verdicts

Give each test one verdict, the most serious that applies. **The table is ranked most serious first**; when two fit, take the higher row. Anything the review doesn't fix on the spot becomes a finding (`finding-template.md`) with a recommendation, and the file's register row points to it. A file's verdict is the most serious of its tests'.

| Verdict | Meaning | Action in Workflow B |
| --- | --- | --- |
| **Product question** | The review exposes a possible bug, or the intended behavior is unclear | Finding; source code is changed only in Resolve, after a decision |
| **Flake** | Fails intermittently (B11) | Finding with the diagnosis |
| **Rewrite** | The test checks the implementation, not the behavior (B2, B4): it needs rewriting against the public interface or with a fake | Apply when it stays inside the test file (real modules, a temp folder, an inline fake at the boundary), then verify and break it by hand; a finding when it needs a new shared fake, a source change or a decision |
| **Test fix** | The documentation is right; the test doesn't fully prove it, breaks a body rule, or mocks a project module without reason (B3) | Apply if small and local, then verify; otherwise a finding |
| **Plan fix** | The Test Plan or Requirements doc is wrong or missing the case | Finding; the plan is edited only in Resolve, after a decision |
| **Wrong layer** | It belongs elsewhere: a source-text check that should be a lint rule or check script; a check that needs the running app (E2E, e2e-tests skill); a check of the visual redline, such as class tokens or markup against a Build Spec (a visual design check) | Finding |
| **Duplicate** | Proves nothing another test doesn't (B10) | Finding |
| **Doc fix** | The test is right; its header, title, ID placement or statement isn't | Apply |
| **Conforms** | A, B and C all pass | None |

**Small and local** (applied in review): a stricter matcher, an awaited assertion, a typed mock, a sleep replaced by fake timers or `vi.waitFor`, a temp folder made unique and removed, a loop turned into `it.each`, a lint warning, a header, a title. **Not small** (a finding): splitting a test into several, adding a missing test, replacing mocks with a fake, rewriting against another interface, anything that changes source code or a plan.
