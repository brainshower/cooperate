---
name: unit-tests
description: >
  Write unit and integration tests (Vitest) to a documented standard, review existing ones
  against it, and act on what the review finds. Use whenever a unit, integration or harness
  test is being created or changed — "write a unit test for X", "add a test for this
  function", "cover T-U-23.1.12", "add a regression test for this bug", "test this
  component"; whenever existing unit tests need checking — "review the unit tests", "review
  the tests in src/main/serve", "is this test testing behavior or implementation", "are
  these tests any good", "continue the unit test review"; and whenever review findings need
  acting on — "what needs my decision", "apply the approved findings", "fix UNIT-012",
  "where is the unit test review at". Every workflow runs the same alignment check: the test
  proves a behavior through the public interface rather than restating the implementation,
  it would fail if that behavior broke, and its title and requirement say what it really
  does. Project specifics (paths, commands, ID grammar, the boundary list, house fakes,
  guardrails) come from a project profile, so the skill is reusable.
---

# Unit Tests — Author, Review, Resolve

A unit test is only worth keeping if three things are true:

1. **It proves a behavior through the public interface.** It checks what a caller could observe (a result, an error, exposed state, a message at a boundary) and not how the code got there. A harmless refactor leaves it green.
2. **It would fail if that behavior broke.** Shown, not assumed: a break-it or a mutation run sees it fail.
3. **Its documentation matches it.** The title, the file header and, for a test from a Test Plan, the requirement statement describe what the test really does.

This skill makes new tests satisfy all three from the start (Workflow A), checks existing tests against them and records what it finds with a recommendation for each (Workflow B), lists what needs a decision (Workflow C), and applies the decided findings (Workflow D). The loop is **Review → decide → Resolve → re-check**, and one register is the record of all of it.

**Evidence over assertion.** Every claim this skill makes about a test rests on something a command can show: the status command's record for the file, a test run, a break-it or mutation record in the register. Report those, not your own reading.

Shared references:

| File | Contents |
|---|---|
| `references/standard.md` | The rules every Vitest test file follows |
| `references/alignment-check.md` | The A/B/C checklist and verdicts, used by every workflow |
| `references/finding-template.md` | The finding entry: IDs, severity, evidence, options, recommendation, decision, status, resolution |
| `references/register-template.md` | The register: summary, awaiting decision, findings, one row per file, record formats, batch reports |

---

## Before anything: load the project profile

Read the public project profile (`unit-tests.project.md`) for commands, the boundary list, house fakes and guardrails. For private traceability and review, also read `unit-tests.review.md` when present. Look in `./.agents/skills/common/`, `./.agents/skills/`, `./skills/`, the repo root and `./docs/`. Together they give you:

- where the tests, fakes, harnesses, Test Plans and Requirements live;
- how to list, lint, type-check, run and get the status of tests;
- the case-ID grammar and the plan-key lookup;
- the boundary list (what may be mocked) and the shared fakes to use instead of mocks;
- which areas count as risky (mutation-tested) and how to run a mutation batch;
- **which tools exist yet** (the profile's tooling status) and the fallback for any that don't;
- where the review register lives and how decisions are asked for;
- **guardrails for running tests on this machine**: follow them exactly.

If no profile exists, stop and ask for those facts; don't guess paths or commands.

Then read the four references in full.

---

## Workflow routing

| Workflow | When |
|---|---|
| **A — Author** | A new unit, integration or harness test is being written, or an existing one changed as part of feature work or a bug fix |
| **B — Review** | Existing tests are being checked: one file, an area, a list, or the whole suite |
| **C — Status & decisions** | "Where is the unit test review at", "what needs my decision" |
| **D — Resolve** | Decided findings are to be applied |

If a request mixes them ("fix this test and check the rest of the file"), run A for the test being written or changed and B for the rest of the file. If the user gives decisions in conversation, record them (C3) before running D.

---
---

# Workflow A — Author

Tests come first: the test is written and seen failing before the code that makes it pass.

## A1 — Name the behavior

Before writing code, write down in one sentence the behavior the test proves, and where it comes from:

- **A Test Plan case** (the normal route in feature work): find the plan through the profile's plan-key lookup, read the case and the requirement it traces to. The behavior is the case's expected result. Before using the ID, check no other test has it: `grep -rn "'<case-id> " src scripts` finds titles, and the status command reports any ID used twice (one case ID belongs to one test or one `describe`; standard §5).
- **A bug fix:** the behavior the bug broke. The test reproduces the bug.
- **A test with no plan case** (a helper, a contributor change): state the behavior in the title, and give the file a `NO-TRACE:` reason. If plan cases exercise this code from another file, name them in the `NO-TRACE:` line instead of reusing their IDs (standard §4).
- **None of these:** the behavior has no requirement. Say so to the user and suggest where it belongs; don't invent scope.

## A2 — Choose the kind and the seam

- **Kind** (standard §2): unit, integration or harness. Choose the cheapest that can prove the behavior. If proving it needs real windows, real input or the running app, it is an E2E test: use the e2e-tests skill.
- **Seam:** the public interface you will drive (the export, the IPC channel, the rendered component) and the outcome you will observe.
- **Doubles:** list what the unit touches. Keep everything real that is fast and deterministic. For each boundary (the profile's list), use the house fake if there is one, then a stub, and a mock only to check a message going out. If you're about to mock a project module that isn't on the boundary list, stop: test through it, or use or create a shared fake.

## A3 — Place it

- Add to the existing test file for the subject when there is one; otherwise create `<subject>.test.ts(x)` beside the code. Name files by subject, never by phase, round, gap or fix.
- Use the profile's fakes and harnesses; don't hand-roll an app, a store or a model fake that already exists.

## A4 — Write it

Follow `standard.md`:

- the file header (§4) and, for a traced test, the case ID in the title and the `// Requirement:` statement above it (§5), written from what the requirement context command prints for it (profile);
- arrange, act, assert, visible in the test; one behavior; no logic around assertions; `it.each`/`it.for` for several inputs (§6);
- strict assertions on the outcome; every promise assertion awaited; fake timers or signals, never sleeps (§6);
- its own state and temp folder, removed afterwards; never real user files (§7);
- components through Testing Library: query by role or label, act with `userEvent`, assert what is shown (§8);
- **the failure and edge cases** of the behavior, each its own test.

## A5 — See it fail, then make it pass

1. Run the new test before the code exists (or with the bug still present). It must **fail for the right reason**: the assertion on the behavior, not an import error or a typo. Note the failing run for the report.
2. Write the code until it passes.
3. For a changed test, or one written after the code: **break the behavior** (invert a condition, remove the call, return early) and see the test fail at the expected assertion, then restore. **Every test, and every `it.each` row, must be seen failing under some break.** Confirm the working tree has no leftover change from the experiment (keep a copy of the file before a combined break and restore from it). In a risky area (profile), a mutation run on the changed source can stand in for the hand break-its.

If a break leaves a test green, the code may reach the behavior by a second path, or two guards may overlap. Find every path and break them together, then decide whether the test or your model of the code was wrong.

## A6 — Check and run it

Run the status command on the touched files (`npm run test:unit:status -- <files> --table`; `--no-types` skips the minute-long type check while iterating, but run it once at the end). Finish with the files `ok` apart from the judgment fields this workflow fills. Run only the touched test files, following the guardrails.

## A7 — Report

Tell the user, briefly: the behavior each test proves, the case IDs covered, the failing run before the code, how you showed it fails when the behavior breaks, and the status and run results. Mention any requirement gap or product question, with a recommendation.

If a review register exists, add or update the file's row (verdict `Conforms`, "written to standard") with its review, break-it and requirement records in the fixed formats.

---
---

# Workflow B — Review

## B1 — Set the scope and the register

- **Scope:** the file(s), area or "all" the user named. Batch by area (the profile lists the areas), so one batch reviews related code.
- **The register** (path in the private profile) is the report. If it doesn't exist, create it from `references/register-template.md`, generating one row per file from the suite's list command.
- Note the commit at the start of the batch.
- **Get the baseline** for the batch's files: the status command's records (or the fallback's lint counts). Keep them for the batch report's before → after line.

## B2 — Review one file at a time

For each file:

1. **Get its status** and carry its record into the review: lint problems, duplicate case IDs, review flags (project mocks, source-text reads, sleeps, home paths, disables), stale records.
2. **Read** the test file in full, the shared fakes it uses, the plan case and requirement for traced tests (the requirement context command prints them, profile), and **the source under test**: you can't judge B1–B5 without knowing what the code does and what its public interface is.
3. For **each test**, run `alignment-check.md` A, B and C and give it one verdict. For a large file, judge `describe` blocks that share a pattern together, but give every test its verdict.
4. **Apply what the review owns, record the rest:**
   - *Doc fix:* header, title, ID placement, requirement statements, reasons on lint exceptions. Apply. Start with the mechanical part: the codemod and `eslint --fix` (profile, Commands), then read their diff.
   - *Test fix, small and local:* a stricter matcher, an awaited assertion, a sleep replaced by fake timers, a typed mock, a lint warning. Apply, then verify (step 6).
   - *Rewrite inside the test file:* replacing spy or change-detector assertions with outcomes through the public interface, real project modules or a temp folder in place of mocks. Apply, then verify and break it by hand (step 7).
   - **Everything else becomes a finding:** a rewrite that needs a new shared fake or a source change, a source-text test to turn into lint, a duplicate, a plan fix, a product question, a flake.
5. **Write each finding with a recommendation** (`finding-template.md`): the standard's rule, what the code really does (cite file:lines), how the suite already solves the same thing (prefer the existing fake or pattern), the options, the recommended change in enough detail for Workflow D to apply without re-investigating, and a confidence. Before recommending a code change as a one-liner, try it and run the type check: a value of the wrong type can pass the tests and still be wrong.
6. **Verify:** run the status command on the file, with the type check (Vitest doesn't type-check, so a file can pass its tests with type errors), and run the file's tests (see B3). After any `eslint --fix`, run the tests again: an automatic fix can change what an assertion means. The file should be `ok` apart from outstanding judgments.
7. **Prove it where the profile's break-it rules call for it:** a mutation run on the file's sources during the review, closing each survivor with a test or an equivalent reason; a hand break-it for tests the review changed, tests the smells flagged, and tests you doubt. Record each in the fixed format.
8. **Fill in the register:** the file row with its verdict and records, new findings, index lines. Record commits as they are on the main branch: if the work is rebased before it merges, record after the rebase.

Keep it quick: the review checks and tidies, and investigates enough to recommend; it doesn't redesign the file. Never renumber or rename case IDs. Never edit a Requirements document, a Test Plan or source code in this workflow: those are findings, applied in Workflow D after a decision.

## B3 — Large scopes

For an area or the whole suite, work from the status command's `fix` and `review` queues, area by area, following the private profile's batch order:

- **One reviewer sub-agent at a time**, unless the profile says otherwise. Each reviewer owns its files; none edits the register, a plan, source code or a shared fake during review.
- **One heavy job at a time.** With one reviewer at a time, the reviewer runs its own files' tests and hand break-its, one job at a time, and restores each break; the lead re-runs the batch's tests, lint and status before recording it, and runs mutation. With reviewers in parallel, reviewers only lint and type-check and the lead runs everything.
- **Findings get provisional IDs** (`G1-01`, …). Reviewers hand back their finding entries and file rows; the lead merges them, numbering findings after the register's last ID.
- **The lead checks the merge:** one row per file, every finding complete, derived sections regenerated.

## B4 — Batch report

1. Append a **batch report** to register §6 (template format), including status before → after for the batch's files, and the mutation results with any equivalent mutants.
2. Regenerate the derived sections (§1–§3) from the rows and entries.
3. Run the status command on the batch's files after merging.
4. **Fold the batch's lessons in before the next batch starts:** what slowed the reviewer, a rule that was wrong or missing, a pattern worth reusing, a tool bug (fixed test first). Edit the skill, the standard, the profile or the tool now, in its own commit; the next batch's brief starts from the updated skill. Don't save lessons up for the end of a phase.
5. Tell the user, briefly: what was reviewed, counts by verdict, fixes applied and verified, the proof records added, and new findings by severity; then **ask for decisions** as in C2, for Blocker and Major findings at least.

---
---

# Workflow C — Status & decisions

## C1 — Status

Run the status command on the scope the user asked about (`--all` for the suite) and report its summary. Use the register for judgments and findings that need decisions.

## C2 — Ask for decisions

List the `Open` findings, most severe first, in the form the profile asks for (by default: in chat, as text, not pop-up questions). For each: the ID, file:line and the problem in one line; the numbered options; **the recommendation and why**, with its confidence; where the evidence is. Group findings that share a cause or a fix ("UNIT-004, -009, -013: the same internal mock of the window registry — one shared fake").

## C3 — Record decisions

Write each decision into its finding's **Decision** field (who, date, and `Approved (as recommended)`, `Approved option N`, `Changed: <instruction>` or `Won't fix: <reason>`) and set the status to `Decided` (or `Won't fix`). Only the user chooses Won't fix. Regenerate §1–§3.

---
---

# Workflow D — Resolve

Apply decided findings and verify each one. Input: the findings the user named, or every `Decided` finding.

## D1 — Prepare

- Re-read each finding and its decision. If the test or code changed since the finding's batch (check `git log`), re-check the problem still exists; if not, mark it `Superseded` (raising a new finding if needed) rather than applying a stale fix.
- Order the work: product questions (source fixes) first, since they change what tests should assert; then shared fakes and new lint rules other fixes depend on; then rewrites and test fixes; then plan fixes; then duplicates and wrong-layer moves.
- **New case IDs are assigned once**, by whoever edits the plan, in finding order, before any test is retitled.
- **Scope:** a recommendation to change files outside the batch (apply a new fake everywhere) is applied to the batch's files; the rest go in their own batches. Say so in the resolution.

## D2 — Apply, by type

| Type | How to apply |
|---|---|
| **Test fix** | Make the change the decision describes, following A4. Then A5 step 3: break the behavior and see the test fail for the right reason |
| **Rewrite** | Rewrite the test against the public interface with real code or a shared fake, following A2–A4. The rewritten test must fail when the behavior is broken (A5) and pass through a harmless internal change |
| **Product question** (source change approved) | Write the failing test first, then fix the source; confirm the test fails without the fix and passes with it. Check UI changes in the running app as the profile requires |
| **Plan fix** | Edit the Test Plan or Requirements doc exactly as decided; note the user approved it. Keep the case ID |
| **Wrong layer** | Write the lint rule or check script that replaces a source-text test, covering dynamic `import()` and `vi.mock` strings where the test did, and prove it catches the violation (add the violation, see it reported, remove it); then remove the test. If the test carried a plan case, also make the Plan fix that marks the case `Proven by: lint <rule>` (or `script <name>`), so the case isn't left without proof. A visual-redline check moves to a visual design check; a running-app check to the e2e-tests skill |
| **Duplicate** | Remove or merge as decided; make sure the behavior is still proven by the test that stays |
| **Flake** | Apply the diagnosed fix; run the file repeatedly (profile) to show it holds |

If a decision says `Changed: <instruction>`, follow it; if it conflicts with the standard, apply it and note the conflict in the resolution.

## D3 — Verify

For each resolved finding: run the alignment check on the affected tests again; run the affected test files; run the status command on them. A fix is verified only when the test passes **and** has been seen to fail when the behavior is broken (a break-it or a mutation run with no unexplained survivor in the changed code).

**Break experiments, honestly.** Break one behavior at a time, see the expected test fail at the expected assertion for the stated reason, and restore. Don't break something the test's arrange step also uses: the test fails early and proves nothing about the assertion.

## D4 — Record

- Add the **Resolution** annotation to each finding and set it `Fixed`. A finding that couldn't be completed stays `Decided` with the reason, or is `Superseded` by a new finding.
- Update the file rows (verdict, review, break-it, mutation and requirement records).
- Append a **Resolve batch report**, regenerate §1–§3 and run the status command on the affected files.
- Tell the user what was resolved, how it was verified, anything that couldn't be, and new findings with recommendations.

Don't commit unless the user asks; when they do, stage only the files this batch changed.

---

## The register invariants

At the end of every batch (B4, C3, D4), check and fix:

1. **Every test file has a row**, and every row has a verdict once its file is reviewed.
2. **Every finding has** a type, severity, status, recommendation and evidence; every `Decided` finding a decision; every `Fixed` finding a resolution with its verification.
3. **The derived sections agree with the entries.** If they disagree, the entries are right.
4. **Nothing is deleted or renumbered:** removed files are `Removed` rows; changed findings are `Superseded`.

## Things this skill never does

- Renumber, rename or reuse a case ID or a finding ID.
- Edit a Requirements document, a Test Plan or source code during a review (Workflow B).
- Choose `Won't fix` for the user.
- Weaken an assertion, add a skip, raise a timeout or add a retry to make a test pass. A test that can't pass honestly is a finding.
- Mock a project module to make a test easier to write, when the module isn't on the boundary list.
- Report a test as proven without a run, a break-it or a mutation record to show for it.
- Run the whole unit suite during a review or resolve batch (the profile says when a full run happens).
- Commit evidence files (logs, mutation reports, coverage reports).
- Use the user's real files, or let a test show or focus a window.
