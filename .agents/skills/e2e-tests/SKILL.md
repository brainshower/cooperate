---
name: e2e-tests
description: >
  Write end-to-end (Playwright) tests to a documented standard, review existing ones
  against it, and act on what the review finds. Use whenever an E2E test is being
  created or changed — "write an e2e test for X", "add Playwright coverage for this
  case", "cover T-E-5B.2.04", "add a repro test for this bug"; whenever existing E2E
  tests need checking — "review the e2e tests", "review the board specs", "does this
  test actually test what it says", "continue the e2e review"; and whenever review
  findings need acting on — "what needs my decision", "apply the approved findings",
  "fix E2E-012", "resolve the e2e findings", "where is the e2e review at". Every
  workflow runs the same alignment check: the test's documentation follows the
  standard, the test really proves its objective, and the documentation matches what the
  test does. Project specifics (paths, commands, ID grammar, fixtures, guardrails) come
  from a project profile, so the skill is reusable.
---

# E2E Tests — Author, Review, Resolve

An end-to-end test is only worth its run time if three things are true:

1. **Its documentation follows the standard** — a reader can tell from the file alone
   what the test is for, which requirement it proves, and where that requirement is
   written down.
2. **It proves its objective** — its steps and assertions demonstrate the behavior it
   claims, and it would fail if that behavior broke.
3. **The documentation matches the test** — the header, title and Test Plan case
   describe what the test really does, no more and no less.

This skill makes new tests satisfy all three from the start (Workflow A), checks
existing tests against them and records what it finds with a recommendation for each
(Workflow B), lists what needs a decision (Workflow C), and applies the decided
findings (Workflow D). The loop is **Review → decide → Resolve → re-check**, and one
register is the durable record of all of it.

Shared references:

| File | Contents |
|---|---|
| `references/standard.md` | The rules every E2E spec follows |
| `references/alignment-check.md` | The A/B/C checklist and verdicts, used by every workflow |
| `references/finding-template.md` | The finding entry: IDs, severity, evidence, options, recommendation, decision, status, resolution |
| `references/register-template.md` | The register: summary, awaiting decision, findings, per-test rows, batch reports |

---

## Before anything: load the project profile

Read the public project profile (`e2e-tests.project.md`) for commands, fixtures and
rules. For private traceability and review, also read `e2e-tests.review.md` when present.
Look in `./.agents/skills/common/`, `./.agents/skills/`, `./skills/`, the repo root and
`./docs/`. Together they give you, for this project:

- where the specs, fixtures, Test Plans and Requirements live;
- how to list, lint, run and debug the suite;
- the case-ID grammar and the ID shapes already in use;
- which fixture to use for which surface, and the house fakes;
- where the review register lives;
- how the user wants decisions asked for;
- **guardrails for running tests on this machine** — follow them exactly.

If no profile exists, stop and ask for those facts; do not guess paths or commands.

Then read the four references in full.

---

## Workflow routing

| Workflow | When |
|---|---|
| **A — Author** | A new E2E test is being written, or an existing one changed as part of feature work. "Write/add an e2e test", "cover T-E-…", "add a repro test" |
| **B — Review** | Existing tests are being checked: one file, a family, a list, or the whole suite. "Review the e2e tests/specs", "does this test test what it says", "continue the e2e review" |
| **C — Status & decisions** | "Where is the e2e review at", "what needs my decision", "what came out of the review" |
| **D — Resolve** | Decided findings are to be applied. "Apply the approved findings", "fix E2E-012", "resolve the e2e findings" |

If a request mixes them (e.g. "fix this test and check the rest of the file"), run A
for the test being written or changed and B for the rest of the file. If the user gives
decisions in conversation ("approve 3 and 7, skip 9"), record them (Workflow C, C3)
before running D.

---
---

# Workflow A — Author

## A1 — Name the objective

Before writing code, write down in one sentence what the test proves, and where that
comes from:

- **A Test Plan case** (the normal route): read the case and the requirement it traces
  to. The objective is the case's expected result, in user-visible terms.
- **A contributor test or bug repro without a Test Plan:** state the expected
  behavior in a requirement annotation. Link an issue with an `issue` annotation or
  put a reason in the file's `NO-TRACE:` header line.
- **Neither:** the behavior has no requirement. Say so to the user and suggest where
  the requirement belongs (the phase Gaps register, or the Requirements doc); do not
  invent scope. Write the test only if the user confirms.

## A2 — Decide the layer

Apply checks B6 and B7 (`alignment-check.md`): does proving this need the running app —
real windows, real input, real IPC, a real webview or terminal — and is it not already
proven lower down? If it doesn't need the app, write a unit or integration test instead
and say why. E2E is the most expensive and flakiest layer; it is for what only the
running app can show.

## A3 — Place it

- Find the existing spec for this feature (the profile lists family prefixes). Add to it
  when the new case shares its subject and fixture; create a new file only for a new
  subject. Name files by subject, never by phase, round or "fix".
- Use the family fixture the profile names for this surface. Do not hand-roll app
  launch, workspace setup or model fakes.

## A4 — Write it

Follow `standard.md`:

- the file header in field order with the Test Plan key when available. Keep existing
  header prose;
- the EARS-style `requirement` annotation, which states what the test proves;
- `getByTestId` for selections, named timeout constants, strict equality, setup in
  fixtures or hooks and a final assertion;
- the title: `<case-id> <user-observable behavior>`; extra case IDs in a `covers`
  annotation;
- Arrange (fixture / harness) → Act (user gesture) → Assert (web-first, on the
  user-visible outcome);
- no bare sleeps; wait on signals;
- **never take over the screen**: no window shown or focused in the default run;
  simulate focus with the profile's helper, and put a test that needs real OS focus in
  the `@focus` tier;
- a multi-step journey uses named `test.step`s; no conditionals in the body; the
  assertion that proves the objective is in the test body, not a helper;
- **cover the failure/edge path** the requirement names, not just the happy path —
  as its own test, at the lowest layer that can prove it.

If the new test exposes an app bug, fix it and also add a lower-level (unit or
integration) test that reproduces the cause.

## A5 — Prove it can fail

Go through `alignment-check.md` sections A, B and C for each new or changed test. For
B3 ("would it fail if the feature broke?") **demonstrate it, don't just reason about
it**: temporarily break the behavior (revert the fix, invert a condition, stub the
handler) or invert the key assertion, run the test, and confirm it fails *for the
right reason*. This is hand-run mutation testing: a test you have never seen fail
proves nothing. Restore the code afterwards and confirm the working tree has no
leftover changes from the experiment.

If the break leaves the test green, don't conclude the test is weak yet: the app may
reach the behavior by a second path (two safeguards, a remount that resets state).
Find every path — temporary logging helps — and break them all. Then decide whether
the test or your model of the code was wrong; if the code was, correct the finding.

## A6 — Lint and run it

Run the status command on the touched specs. Finish with the touched tests `ok`
apart from the judgment fields this workflow fills. Run only the touched specs,
following the profile's guardrails, with `--repeat-each=3 --retries=0
--fail-on-flaky-tests`. Diagnose any failure under the flake policy in `standard.md`.

## A7 — Report

Tell the user, briefly: the objective of each test, the case IDs covered, how you
showed it fails when the behavior is broken, and the lint and run results. Mention any
requirement gap or product question you hit, with a recommendation.

If a review register exists, add or update the rows for the tests you wrote (verdict
`Conforms`, "written to standard"). Record the confirmed requirement hash and
break-it in the fixed forms in standard §3.

---
---

# Workflow B — Review

## B1 — Set the scope and the register

- Scope: the file(s), family or "all" the user named.
- The **review register** (path in the profile) is the report. If it does not exist,
  create it from `references/register-template.md`, generating every test row from the
  suite's list command so every test has a row. Use the status command's `fix` and
  `review` records to pick batch files within scope. The register is the record of
  verdicts, break-its and findings that the command reads. During traceability,
  pre-project verdicts are historical and every test gets a fresh review.
- Note the commit at the start of the batch; it goes in the batch report.
- **Preconditions** (the profile says whether they hold): the project's lint rules for
  E2E are installed for the status command, and the
  E2E code is type-checked. If either is missing, set it up first, or record in the
  batch report that the review linted or type-checked by hand.
- **Batch by subject, not by file name.** File-name families can be many and small;
  group related ones (the profile lists the groups) so a batch reviews one area.

## B2 — Review one spec file at a time

For each file:

1. **Get its status** with `--context` in a private checkout. Carry the file record
   into the review brief and use its fixes, smell flags and plan context.
2. **Read** the spec in full and the fixture it uses; the Test Plan section(s) its case
   IDs point to (resolve each ID through the Test Plan the file header names — short
   IDs can repeat across plans) and the requirements they trace to (for untraced tests, the profile's
   phase-docs location for the feature); and **the app code the tests exercise** — the
   components, handlers and IPC behind the behavior. You can't judge whether a test
   proves its objective (B2–B4) without knowing what the code actually does.
3. For **each test**, run `alignment-check.md` A, B and C and give it one verdict. B3 is
   includes a break-it for flagged tests, changed bodies, tests changed by review
   and any test the reviewer doubts. Confirm or correct the requirement statement.
4. **Apply what the review owns, record the rest:**
   - *Doc fix* — header, title, ID placement, requirement annotations and reasons on lint exceptions.
     Apply directly.
   - *Test fix, small and local* — a stronger assertion, a sleep replaced by a signal,
     the act moved onto the user path. Apply, then verify (step 6).
   - **Everything else becomes a finding** (`finding-template.md`): larger test fixes,
     plan fixes, wrong layer, duplicates, untraceable tests, product questions, flakes.
5. **Write each finding with a recommendation.** Gather the evidence the template asks
   for, then recommend:
   - *Standard* — which rule, and what compliance looks like for this test;
   - *Code* — what the app really does (read it; cite file:lines). This decides
     whether the test, the plan or the app is the thing that's wrong;
   - *Patterns* — how the suite already solves the same situation (search other specs
     and fixtures: the same helper, the same kind of wait, the same assertion shape).
     Recommend the existing pattern over a new one;
   - *Docs and history* — the requirement and plan text, and the commit that shaped
     the test, when it explains a choice that looks wrong.
   Give the options you considered, the recommended one, the concrete change (specific
   enough for Workflow D to apply without re-investigating), and a confidence. If the
   evidence is insufficient, say what is missing and mark confidence Low.
6. **Verify** with the status command and run specs whose test code changed, following
   the profile. The touched tests should be `ok` apart from outstanding judgments.
7. **Fill in the register** with the test rows, new findings and index lines. Record
   the review round, confirmed requirement hashes and break-its in the fixed forms.

Keep it quick: the review checks and tidies each test and investigates enough to
recommend; it does not redesign the file. Never renumber case IDs or rename existing
ones. Never edit a Requirements document or Test Plan in this workflow, and never
change app code — those are findings, applied in Workflow D after a decision.

## B3 — Large scopes

For a family or the whole suite, work file by file from the status command's
`fix` and `review` queues. Follow the private profile's batch order and reviewer
concurrency rules:

- **Each reviewer owns its files.** No two reviewers edit the same spec, and none edits
  the register, a plan, app code or a shared fixture during review.
- **Reviewers don't run tests.** They lint and type-check; the lead runs every changed
  spec, serially (the profile's guardrails), and any break experiment.
- **Findings get provisional IDs** (`G1-01`, `G2-01`, …) and reviewers hand back two
  files: their finding entries and their test rows. The lead merges them, which numbers
  the findings after the register's last ID (the profile's register tool does this).
- **The lead checks the merge**: one row per test, each finding complete, the derived
  sections regenerated.

## B4 — Batch report

At the end of a batch:

1. Append a **batch report** to register §6 (format in the template).
2. Bring the rows in line with the suite and regenerate the derived sections (§1
   Summary, §2 Awaiting decision, §3 Findings index) — with the profile's register tool
   if it has one, so the counts come from the rows and entries, not from hand edits.
3. Run the status command on the batch files after merging the register rows.
4. Tell the user, briefly: what was reviewed, counts by verdict, fixes applied and
   verified, and the new findings by severity — then **ask for decisions** the way
   Workflow C does (C2), for the Blocker and Major findings at least.

---
---

# Workflow C — Status & decisions

## C1 — Status

Run the status command with `--all` and report its summary and family counts.
Use the register for details of judgments and findings that need decisions.

## C2 — Ask for decisions

List the `Open` findings, most severe first, in the form the profile asks for (by
default: in chat, as text — not pop-up questions). For each:

- the finding ID, file:line and the problem in one line;
- the options, numbered;
- **the recommendation and why**, with its confidence;
- where the full evidence is (the register entry).

Group findings that share a cause or a fix ("E2E-004, -009, -013: the same bare-sleep
pattern in the canvas specs — one fix") so the user can decide them together.

## C3 — Record decisions

When the user decides (in chat or by editing the register), write each decision into
its finding's **Decision** field — who, date, and `Approved (as recommended)`,
`Approved option N`, `Changed: <instruction>`, or `Won't fix: <reason>` — and set the
status to `Decided` (or `Won't fix`). Only the user can choose Won't fix. Regenerate
§1–§3.

---
---

# Workflow D — Resolve

Apply decided findings and verify each one. Input: the findings named by the user, or
every finding with status `Decided`.

## D1 — Prepare

- Re-read each finding's entry and decision. If the code or test has changed since the
  finding was written (check `git log` on the files after the finding's batch commit),
  re-check that the problem still exists; if it doesn't, or it has changed, record that
  and mark the finding `Superseded` (raising a new one if needed) instead of applying a
  stale fix.
- Order the work: product questions (app fixes) first, since they can change what other
  tests should assert; then test fixes; then plan fixes; then wrong-layer and duplicate
  moves.
- **New case IDs are assigned once.** Findings propose "the next free number in
  <plan>"; several may propose the same one. Whoever edits that plan assigns them, in
  finding order, before any spec is retitled.
- **Splitting a resolve batch across agents:** one agent owns each Requirements/Test
  Plan doc (and assigns its numbers); spec files are owned by one agent at a time — doc
  and title changes first, then test-logic changes to the same files; the lead runs all
  tests.
- **Scope.** A recommendation to change many files the batch didn't review (for example
  "apply this pattern suite-wide") is applied to the batch's files; the rest are done in
  their own review batches. Say so in the resolution.

## D2 — Apply, by type

| Type | How to apply |
|---|---|
| **Test fix** | Make the change the decision describes, following Workflow A4. Then A5: break the behavior and see the test fail for the right reason |
| **Product question** (app change approved) | Fix the app; add a lower-level test that reproduces the cause and fails without the fix; confirm the E2E test passes with the fix and fails without it. Check UI changes in the running app as the profile requires |
| **Plan fix** | Edit the Test Plan or Requirements doc exactly as decided; note in the finding that the user approved the plan change. Keep the case ID; never renumber |
| **Wrong layer / Duplicate** | Write (or point to) the unit/integration test that proves the behavior and confirm it fails when the behavior is broken; then remove, slim or keep the E2E test as decided, updating its register row |
| **Untraceable** | Add the `NO-TRACE:` header or link the requirement the user named; add a Gaps register row if decided |
| **Flake** | Apply the diagnosed fix (app, test, or recorded environment note) per the flake policy |

If a decision says `Changed: <instruction>`, follow the instruction; if it conflicts with
the standard, apply it and note the conflict in the resolution.

## D3 — Verify

For each resolved finding: run the alignment check on the affected test(s) again
(A, B and C). Run the affected specs with `--repeat-each=3 --retries=0
--fail-on-flaky-tests` and any lower-level tests you added. Finish with the touched
tests `ok` in the status command apart from judgments being recorded. A fix is verified only
when the test passes **and** has been seen to fail when the behavior is broken.

**Break experiments, efficiently and honestly.** Several breaks that affect different
tests can share one rebuild; run each affected test and check it fails at the new
assertion, for the stated reason. Don't break something an earlier step of the same
test also uses (a shared component): the test fails early and proves nothing about the
new check. Restore and rebuild before the next real run.

A fix can expose a new problem — making tests independent can turn a passing test red
because it relied on what an earlier test left behind. That is a new finding, not a
failed fix. If the requirement already settles what must happen (the test's own case
says so), fix it in this batch and record it as a finding with its resolution;
otherwise raise it for a decision.

## D4 — Record

- Add the **Resolution** annotation to each finding (`finding-template.md`) and set the
  status to `Fixed`. A finding that could not be completed keeps `Decided` with the
  reason, or is `Superseded` by a new finding.
- Update the affected test rows (verdict now `Conforms`, or the new state); tests that
  were split, merged or moved are synced from the suite list (the profile's register
  tool keeps removed tests as `Removed` rows and adds the new ones).
- Record confirmed requirement hashes and break-its in the fixed forms in standard §3.
- Append a **Resolve batch report** to §6, regenerate §1–§3 and run status on the affected files.
- Tell the user what was resolved, how it was verified, anything that couldn't be, and
  any new findings that came out of it (with recommendations).

Do not commit unless the user asks; when they do, stage only the files this batch
changed.

---

## The register invariants

At the end of every batch (B4, C3, D4), check and fix:

1. **Every test has a row**, and every row has a verdict once its file is reviewed.
2. **Every finding has** a type, severity, status, recommendation and evidence; every
   `Decided` finding has a decision; every `Fixed` finding has a resolution with its
   verification.
3. **The derived sections agree with the entries** (§1 counts, §2, §3). If they
   disagree, the entries are right and the derived sections are regenerated.
4. **Nothing is deleted or renumbered** — tests that left the suite are `Removed` rows;
   findings that changed are `Superseded`.

## Things this skill never does

- Renumber, rename or reuse a case ID or a finding ID.
- Edit a Requirements document, a Test Plan or app code during a review (Workflow B);
  those changes happen in Workflow D after the user decides.
- Choose `Won't fix` for the user.
- Weaken an assertion, add a skip or add a retry to make a test pass. A test that cannot
  be made to pass honestly is a finding.
- Run the whole E2E suite during a review or resolve batch (the profile says when a
  full run happens).
- Commit evidence files (screenshots, traces, logs).
- Let a default-run test show, raise or focus a window on the screen of the machine
  it runs on (standard §4).
