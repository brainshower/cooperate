# E2E test standard

The rules every E2E spec follows. Project values (paths, ID grammar, fixture names,
commands) come from the profile; the rationale and research behind these rules are in
the document the profile names as the standard's background.

## 1. File header

Every spec file starts with a `//` block. Fixed fields, in this order, then free prose:

```ts
// <Feature> — <one-line scope> — Phase <id> (REQ-<ids>)
// Test Plan: <plan-key> §<section>
// <what the file drives and how; one fixture/panel per test; known limits>
```

- A file whose tests trace to more than one plan names them all:
  `// Test Plans: <key> §<section>, <key> §<section>`. Each case ID resolves to the
  plan whose case table defines it; if two of them define the same ID (short IDs), the
  test names its plan: `{ annotation: { type: 'plan', description: '<plan-key>' } }`.
- A feature whose Plan has no REQ ids (a smaller feature's single `Plan.md`) cites the
  Plan sections it proves in their place: `Phase <id> (Plan §<n> <name>, §<n>)`.
- A contributor test without a Test Plan still states its requirement. Link an issue with
  `{ type: 'issue', description: '<issue URL>' }` or explain the absence of a plan in
  `// NO-TRACE: <reason>`. Place a standalone issue annotation on each untraced test
  that relies on that issue for traceability.
- Plan keys are stable lowercase names resolved through the private plan lookup. Cite
  the key by itself when the plan has no numbered sections.
- Mechanism notes ("how this works") go after the fields, never instead of them.
- When adding fields to an existing header, keep its prose.

## 2. Test titles and case IDs

```
<case-id> <present-tense, user-observable behavior>
```

- The case ID follows the profile's grammar. Never renumber or rename an existing ID;
  new cases use the profile's preferred form.
- The ID exists in the Test Plan the header names, and each plan E2E case is covered by
  exactly one test.
- When a Test Plan explicitly assigns one case to a group of scenarios, define a table
  and generate the tests from one declaration in a loop. Start each generated title with
  the same case ID and name its scenario distinctly. Each scenario gets its own setup and
  assertions and runs independently. Give each variant only the requirement annotations
  for the behavior it checks. Case-duplicate findings outside this pattern go to review.

  ```ts
  for (const scenario of scenarios) {
    test(`T-E-032 ${scenario.title}`, { annotation: scenario.requirements }, async () => {
      const actual = await test.step(scenario.title, scenario.measure)
      expect(actual).toStrictEqual(scenario.expected)
    })
  }
  ```

- A test that covers several plan cases keeps one primary ID in the title and lists the
  rest in an annotation:
  ```ts
  test('T-E-034 release and review complete the handoff',
    { annotation: { type: 'covers', description: 'T-E-5B.3.01, T-E-5B.3.02' } },
    async () => { … })
  ```
- The behavior text says what the user does and sees, not how it is implemented:
  `'a title result reveals and selects a card below the visible column'`, not
  `'scrollIntoView sets scrollTop'`.

## 3. What an E2E test is for

> An E2E test proves requirements **in the running app** through what a user does
> and sees. The `requirement` annotations are the source of truth for what the test proves. The case
> ID traces to the Test Plan when one exists. If you cannot name the requirement, the case belongs
> elsewhere or the requirement is missing — record the gap, don't guess. If the behavior
> can be proven without the running app, it belongs in a unit or integration test.

Give each `requirement` annotation one EARS sentence with exactly one `shall` and
one requirement or acceptance criterion. State the part the test proves. Use an
annotation array when one test proves several requirements or criteria. An ID may
appear in several annotations when the test proves distinct parts of that requirement.

```ts
{ type: 'requirement', description: 'REQ-012: When the user drops a card on another column, the board shall show the card at the drop position.' }
```

Use the plain form `The <system> shall <response>.` for unconditional behavior,
`When <trigger>, the <system> shall <response>.` for events,
`While <state>, the <system> shall <response>.` for states,
`Where <feature applies>, the <system> shall <response>.` for optional features,
and `If <unwanted condition>, then the <system> shall <response>.` for unwanted
behavior. The private Requirements document holds the rationale and history. A
drafting tool proposes one statement per cited acceptance criterion. The reviewer confirms each draft.

When a test proves a requirement from a plan other than its case's plan, add
one `requirement-source` annotation for that requirement ID alongside its
one-`shall` `requirement` annotation. Write the description as
`REQ-<id>: <plan-key>`, with one space after the colon.

```ts
{ type: 'requirement-source', description: 'REQ-042: voice-interface' }
```

The status script uses that plan's Requirements document for the named ID's
lookup, draft text and confirmation hash. The source applies to every
`requirement` statement for that ID in the test. Case ownership and coverage
continue to follow the test title and its `plan` and `covers` annotations.

In the register row, use `Traceability review: <SHA-256>` for the reviewed test body
(the status script hashes its syntax without comments). Separate records with
semicolons. Record `Requirement confirmed: <REQ-ID> <SHA-256>` once per
confirmed requirement, using the hash of that requirement's text in its Requirements
document. Reconfirm if the status script flags a change. Record verified break-its as
`Break-it: <commit> <app file(s)> — <what was broken>`.

Two rules of thumb from the test-pyramid literature (Fowler, *The Practical Test
Pyramid*; Google Testing Blog):

- **Push tests as far down as they can go.** E2E is for user journeys and for what only
  the running app can show (real windows, input, focus, IPC, webviews, terminals). Edge
  cases and input variations belong at the lowest layer that can prove them.
- **If an E2E test catches a bug that no lower-level test catches, add the lower-level
  test too**, so the next regression fails fast and points at the cause.

## 4. Body

- **Arrange / Act / Assert** (given / when / then). Arrange through the family fixture
  or harness; act with user gestures; assert with web-first assertions on the
  user-visible outcome. Comment the three phases in tests longer than ~15 lines.
- **Steps for journeys.** A test that walks through several user steps wraps each in
  `test.step('<what the user does>', …)`. Steps appear by name in the report and the
  trace, so a failure says which step broke. Shared helpers that perform a user action
  are wrapped in a step with `{ box: true }`, so an error points at the test line that
  called the helper rather than inside it.
- **Readable on its own** (Google: "DAMP, not DRY", "don't put logic in tests"). A
  reader understands the test without opening helpers. No `if`/`switch` in a test body.
  To run the same behavior over several inputs, generate one test per input
  (`for (const kind of kinds) test(\`… ${kind} …\`, …)`), rather than looping over the
  inputs inside one test, so each input passes or fails on its own.
- **Helpers live in the family fixture** — launching, seeding and multi-step user
  actions, with selectors defined once (the purpose of Playwright's page-object
  pattern). But **the assertion that proves the objective stays in the test body**,
  visible to the reader; helpers may assert preconditions only.
- **Select every element with `getByTestId`.** For an existing `data-*` selector,
  use the attribute name without `data-` as its ID. For a fixed set of state values,
  put the selected value in the ID, for example `getByTestId('card-active')`.
  For a per-instance identity, use `<kind>-<value>` for the ID. Select an instance
  exactly with `getByTestId(\`canvas-node-${nodeId}\`)` and the whole kind with an
  anchored prefix, `getByTestId(/^canvas-node-/)`. That prefix is reserved for IDs
  generated by the kind. The test-ID audit flags literal IDs under a reserved prefix.
  For a third-party element, put the ID on the app-owned wrapper. In the
  `E2E_VERIFY_TESTIDS=1` run, pass `{ relation: 'contains' }` as the fifth
  argument to `verifyConvertedTestId`. At each former use, verify that the
  old selector finds exactly one element in scope and that the new ID finds
  exactly one wrapper containing that element as its sole match for the old
  selector. Verify visibility when the original check requires it. For clicks,
  typing or focus, verify that the action still reaches the third-party
  element. Record the conversion as containment and remove the temporary
  verification call after the run.
  If an element already has an ID, merge the references onto one ID and report the
  merge for review. Use a unique locator in scope. Allow `first()`, `last()` or
  `nth()` only when position is the behavior under test, with a line-level disable
  explaining why.
- Use named fixture constants for explicit time limits and let actions use Playwright's
  actionability waits. Use `toStrictEqual` for structural equality.
- Put mutable setup in fixtures or hooks. End the test on the assertion that proves
  its objective. Put cleanup in the fixture or `afterEach`.
- **Wait on signals, not time.** `expect(locator)…`, `expect.poll(…)`, or a fixture
  "settled" helper. A fixed sleep (`waitForTimeout`) needs a comment saying what it
  waits for and why no signal exists. (Playwright: *"Never wait for timeout in
  production. Tests that wait for time are inherently flaky."*)
- **Harness calls** arrange state. When the objective is a gesture or a visible result,
  the act and the final assertion go through the UI, or the harness assertion is backed
  by a visible one.
- **One behavior per test.** Split independent assertions that can fail independently;
  `expect.soft` only for deliberately coupled checks.
- **Normal and failure cases.** Each feature's coverage includes the failure/edge path
  its requirement names (invalid input, missing item, refused action), at the lowest
  layer that can prove it. It is an E2E test when the failure is something only the
  running app shows (an error the user sees, a refused drag, focus that doesn't move).
- **Hermetic by default.** Use the profile's fakes for models, networks and devices.
  Real services are a separate, explicitly tagged tier, never the default run.
- **Isolated.** Each test gets its own profile, data folders and app instance; state
  that has to outlive one app process (a restart case) lives inside the one test that
  needs it.
- **Restart means quit.** A test that proves something survives a restart quits the
  app the way a user does (answering any quit question) and requires a clean exit
  before relaunching. Killing the app skips everything it saves on quit.
- **Never take over the screen.** The suite runs on a machine someone is using. In the
  default run no app window appears on screen and none takes keyboard focus from the
  person at the machine: test code never shows, raises or activates a window (a window
  `show()`, an app "steal focus" call, a launch option that makes windows visible), and
  the app's own test mode keeps every window it opens hidden. A test that needs a
  window to be "the focused one" simulates the focus the app checks for, using the
  profile's helper, and a test that needs a size sets the hidden window's bounds. Only
  a test whose objective *is* real OS focus (which surface the operating system hands
  keystrokes to) may hold the screen, and it goes in the opt-in real-focus tier (§5),
  never the default run. Real OS focus can't be had without taking the screen: an
  invisible or "inactive" window doesn't get it.

## 5. Tiers

Untagged tests are the default run. Only exceptions are tagged:

| Tag | For |
|---|---|
| `@perf` | performance thresholds (host-speed dependent) |
| `@profile` | leak / soak / profiling runs |
| `@live` | real models, networks or devices |
| `@focus` | real OS keyboard focus — takes the screen, so it runs only on request, when nobody is using the machine (§4, *Never take over the screen*) |

Feature areas come from the file-name prefix; no area tags.

## 6. Skips, quarantine and flakes

- `test.skip(…, '<reason>')` only for deliberate scope limits (platform gates, opt-in
  tiers). `test.fixme('<why> — <gap reference>')` for a known-broken test that can't be
  fixed now, with a row in the phase Gaps register. Never commit `test.only`.
- A test that fails in a full run but passes on its own is **flaky**, and gets a
  diagnosis before any change:
  - **a real race in the app** → fix the app, keep the E2E test as it was (it caught
    the bug), and add a lower-level test that reproduces the cause;
  - **the test depends on timing or focus it doesn't control** → fix the test;
  - **the environment** (machine asleep, another app took focus) → record it, no change.
- Never weaken an assertion, add a retry, or lengthen a sleep to make a flake go away.

## 7. Failure evidence

A failing test leaves a trace and a screenshot in the test output folder (the profile
says how the project's launcher records them). Evidence stays local; it is never
committed.

Tracing has a cost: Playwright advises against tracing every test, because it is
performance-heavy. Keeping a trace only on failure still records every test, so measure
the slowdown before adopting it; if it is significant, keep the failure screenshot
always and record the trace when re-running the failed spec on its own.

## 8. Lint

Static rules catch what review shouldn't have to. Playwright recommends the
`no-floating-promises` rule (a missing `await` silently skips a check); the community
`eslint-plugin-playwright` recommended set covers most of this standard mechanically —
`missing-playwright-await`, `no-wait-for-timeout`, `no-focused-test`, `expect-expect`
(every test asserts something), `no-conditional-in-test`, `prefer-web-first-assertions`,
`valid-title`, `no-standalone-expect`. The profile says which rules the project runs and
which project-specific rules (case IDs, header) are added on top.

The Playwright recommended rules and opted-in rules take precedence where Playwright's
documentation supports them. The status script is the scripted conformance check.
Clear a smell at its location with a rule-specific disable comment and a reason.

Install the rules **before** reviewing against them. Disable comments that name a rule
from a plugin that isn't installed break the lint run itself. Type-check E2E code too:
a test calling a helper with the wrong shape compiles nowhere but still runs.

### SUIT smell coverage

The entries follow the [SUIT catalog](https://github.com/serval-uni-lu/suit-smell-catalog).
“Review” entries are outside lint scope because the distinction requires context.

| Catalog entry | Coverage and reason |
|---|---|
| 1. Repeated action code | Review (B9). Extract shared fixture actions when repetition obscures intent. |
| 2. Elaborate setup | Existing `playwright/require-hook` catches module setup. B9 checks inline setup that belongs in fixtures. |
| 3. Conditional checks | Existing `playwright/no-conditional-expect` catches branch-dependent assertions. |
| 4. Opaque failure | Review (B9). Named steps and failure evidence should explain where and why a journey failed. |
| 5. Hard-to-find data | Review (B9). Fixture inputs must be discoverable from the spec. |
| 6. Interdependent tests | Review (B8). Shared state can cross fixture and process boundaries. |
| 7. UI scripted directly | Review (B4). Scripts can legitimately arrange state and may also bypass the gesture under test. |
| 8. Repeated verification | Review (B7). Compare the behavior across tests and layers. |
| 9. Unrelated objectives | Review (B1–B2). One journey can legitimately assert several intermediate outcomes. |
| 10. Environment baked in | Review (B8). The status script catches private document and absolute home paths as a subset. |
| 11. Fixture data hidden | Review (B9). The meaningful inputs should be visible at the call site. |
| 12. Implementation coupling | New `e2e/self-fulfilling-assertion` flags assertions on state set through the harness. B4 checks other coupling. |
| 13. Mismatched hierarchy | Not applicable to the catalog's keyword/class hierarchy. Cate uses family fixtures. |
| 14. Inconsistent terminology | Review (C1). Match the vocabulary of the behavior and plan. |
| 15. Implementation leaks into criteria | Review (C1). Requirements describe an observable effect. |
| 16. Slow feedback | Outside per-test lint scope. Focused runs and lower-layer coverage give early feedback. |
| 17. Scattered lifecycle operations | New `e2e/killed-not-quit` flags the restart smell. B3 traces shutdown through the fixture. |
| 18. Overlong steps | New `e2e/long-journey-without-steps` flags long unstructured journeys. B9 checks step boundaries. |
| 19. Pass-through helper | Review (B9). A wrapper can carry a meaningful fixture contract. |
| 20. Absent check | Existing `playwright/expect-expect` plus new `e2e/assertion-free-body` flag a missing direct assertion. |
| 21. Ambiguous first-person actor | Not applicable to the imperative test API. Title and step phrasing are checked in B9. |
| 22. Excessive logging | Review (B9). Diagnostics may help reproduce a failure and need context. |
| 23. Unclear objective | Existing `playwright/no-conditional-in-test` catches complexity from branches. B1 checks clarity. |
| 24. Inline expected-result calculation | Review (B2). Identify calculations that repeat production logic. |
| 25. Extraneous assertions | Review (B2/C1). Relevance depends on the requirement. |
| 26. Filler step prose | Review (B9). Only a reader can judge whether prose adds information. |
| 27. Fragile selectors | Existing `playwright/no-raw-locators` and `playwright/no-nth-methods` catch raw and positional locators. |
| 28. Hidden checks | New `e2e/assertion-free-body` catches helper-only assertions. B2 checks that the direct assertion proves the objective. |
| 29. Brittle synchronization | Existing `playwright/no-wait-for-timeout` and `playwright/prefer-web-first-assertions`. New `e2e/negative-first` flags missing positive signals. |
| 30. Recomputing expensive data | Outside per-test lint scope. Measure fixture cost before caching. |
| 31. Release-specific data | Review (B8). Use reproducible synthetic fixtures. |
| 32. Unnecessary UI traversal | Review (B4/B9). Which navigation matters depends on the behavior. |
| 33. Unrepresentative data | Review (B5). The requirement determines which data shapes matter. |
| 34. Private test data | Outside lint scope for fixture provenance. Use synthetic inputs and keep test evidence local. |
| 35. Uninformative name | Existing `playwright/valid-title` and `e2e/case-id` check shape. C1 checks meaning. |

The new `e2e/swallowed-failure` rule also catches failures hidden by a catch in a test body.
