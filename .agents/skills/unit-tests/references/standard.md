# Unit test standard

The rules every Vitest test file follows: unit, integration and harness tests. Project values (paths, ID grammar, the boundary list, house fakes, commands) come from the profile. The rationale and research behind these rules are in the document the profile names as the standard's background.

The one idea behind all of it: **a test checks a behavior through the unit's public interface, so it fails when the behavior breaks and keeps passing when only the implementation changes.** A test that fails on a harmless refactor (a "brittle" or change-detector test) costs maintenance and teaches people to ignore failures. A test that passes when the behavior breaks proves nothing.

## 1. What a unit test is for

- **One behavior per test.** A behavior is a guarantee the unit makes about how it responds to an input in a given state. Write a test for each behavior, not one for each function or method. If the title needs an "and", it is probably two tests.
- **Through the public interface.** Call the unit the way the rest of the code does: its exports, its IPC channel, its rendered component. Don't export internals only so a test can reach them; test them through the public behavior that uses them. When an internal really needs its own tests, it has become a unit of its own: give it its own module and public interface.
- **Check the outcome, not the mechanism.** Assert what a caller could observe:
  - a return value or a thrown error;
  - state the unit exposes (a store's state, a file on disk in a temp folder, a record in a fake);
  - a message the unit sends out across a boundary (§3).
  
  Don't assert which internal functions ran, in what order, or how many times, unless that call *is* the behavior: a message out of the process, a write to disk, a request to the network.
- **Never the source text.** A test doesn't read a source file and check its text. A rule about code (an import that must not return, a string that must not appear) belongs in a lint rule or a check script, where it applies to every file and says why. A lint rule that replaces such a test covers what the test covered: `no-restricted-imports` sees only static `import`/`export`, so a ban that must also catch dynamic `import()` and `vi.mock('…')` strings needs `no-restricted-syntax` (or a project rule) as well.
- **Constants and types are proven through the behavior that uses them.** Don't assert a constant's value or a type's shape directly: that test only restates the source. Test the behavior that depends on them.
- **Normal use and failure.** Each behavior is tested in normal use and in its failure and edge cases: bad input, a missing file, a rejected promise, an empty list, a timeout.

## 2. Kinds of test

| Kind | What is real | What may be faked | File name |
| --- | --- | --- | --- |
| **Unit** | The unit and anything in-process it depends on that is fast and deterministic | Boundaries only (§3) | `<subject>.test.ts` / `.test.tsx` |
| **Integration** | Several units together, as they run in the app | The process edge: Electron, the OS, the network, the model | `<subject>.integration.test.ts` |
| **Harness** | The agent runtime, driven through the project's harness | The model (a fake model server) and the UI | `<subject>.harness.test.ts` |

The profile lists other suffixes that mark a suite rather than a kind (stress, live) and the harnesses available. Name files by subject, never by phase, round, gap or fix.

## 3. Test doubles

**The order of preference** (Software Engineering at Google, ch. 13):

1. **The real implementation**, when it is fast, deterministic and has simple dependencies.
2. **A fake**: a working, lightweight version (an in-memory store, a fake model server, a temp folder for the file system). Prefer the project's shared fakes (profile) to writing a new one. A shared fake has its own tests showing it behaves like the real thing.
3. **A stub**: a function that returns a fixed value for this test.
4. **Interaction checks** (a mock asserting it was called): only for calls that change state outside the unit, the messages at a boundary. Check the arguments that matter and no more.

**Mock only at boundaries.** The profile's boundary list says what counts: Electron, the file system (prefer a temp folder), child processes and PTYs, the network, timers and the clock, the model, and the few project modules that stand for a process edge. A `vi.mock` of any other project module is a review flag: it usually means the test checks the wiring instead of the behavior, or that a shared fake is missing.

**Mock mechanics:**
- `vi.spyOn` when the test needs to observe or replace one method of a real object; `vi.mock` when a whole module at a boundary has to be replaced.
- Type every mock against the real signature, so the type check catches a stale mock: `vi.fn<typeof realFn>()`, and `vi.mocked(x)` rather than a cast.
- Put `vi.mock` and `vi.hoisted` at the top of the file. `vi.hoisted` holds only the mock handles, never per-test data.
- Mock state never leaks between tests. The config restores mocks and unstubs globals and environment variables before each test (profile); don't rely on what an earlier test left in a mock. A stub every test in a file needs goes in `beforeEach`, since one made in `beforeAll` is gone by the second test.

## 4. File header

Every test file starts with a `//` block, then free prose if the file needs it:

```ts
// <Subject> — <one-line scope>
// Test Plan: <plan-key> §<section>
// NO-TRACE: <reason the untraced tests in this file have no plan case>
```

- `Test Plan:` is present when any test in the file comes from a plan case. A file traced to several plans lists them: `// Test Plans: <key> §<section>, <key> §<section>`. Plan keys come from the profile's lookup.
- `NO-TRACE:` is present when any test in the file has no plan case. A file can carry both lines.
- **A helper whose plan cases live in another file** (the cases test the code that uses it) gets `NO-TRACE:` naming those cases and their file, rather than reusing their IDs: one case ID belongs to one test.
- Mechanism notes ("this file drives X through Y") go after the fields, never instead of them. When adding fields to an existing header, keep its prose.

## 5. Titles, case IDs and requirement statements

```
<case-id> <present-tense behavior>        (a test from a plan case)
<present-tense behavior>                  (a test with no plan case; the header has NO-TRACE)
```

- **The title states the behavior**, so a failure report says what broke: `rejects a lock held by another session`, not `lock test 3` or `handles edge case`.
- **The case ID** follows the profile's grammar. It goes on the test, or on the `describe` when every test inside proves that one case, including the failure and edge paths the case's expected result names. A test of another behavior moves out of that `describe`, with its own ID or under `NO-TRACE:`. One case ID belongs to one test or one `describe` in the whole suite (a short ID, within its plan): never give two tests the same ID. Never renumber or rename an existing ID. Several IDs for one test: the primary in the title, the rest in a `// Covers: <ids>` comment directly above the test.
- **One case proven by tests in several files.** The test that proves the case most directly owns the ID in its title. The others leave the ID out of their titles and cite it on a `// Covers: <id>` line directly above the test (or its `describe`), each with its own requirement statement for the part it proves. A `Covers:` line traces the test, so its file needs the plan line, not `NO-TRACE`. A cited ID is not a repeat, but it must be in a plan the header names.

  ```ts
  // Covers: T-U-23.1.12
  // Requirement: REQ-012: When the lock store rejects a lock, the lock panel shall show the holder's name.
  it('shows who holds a refused lock', () => { … })
  ```
- **The requirement statement.** A test from a plan case carries the requirement it proves, in a comment directly above the test (or its `describe`), in the EARS template:

  ```ts
  // Requirement: REQ-012: When a second session requests a held lock, the lock store shall reject it with the holder's name.
  it('T-U-23.1.12 rejects a lock held by another session', async () => { … })
  ```

  - The statement is the source of truth for what the test proves. It states the part of the requirement the test proves, not the whole requirement.
  - Statements are drafted (by script once the profile lists one, by hand from the plan case's acceptance criterion until then) and confirmed by a reviewer. A draft is written `// Requirement (draft): …` and becomes `// Requirement: …` only when a reviewer confirms it. One statement per test (or `describe`), naming every REQ it proves (`// Requirement: REQ-001, REQ-008: …`); a second `Requirement` line isn't read as part of it. A reviewer confirms a statement only against the text of the requirement the case's plan row names (for a design-gap case with no REQ, the Design Gaps entry the row cites: `// Requirement: DGAP-NNN: …`); where that text disagrees with the code or the row names the wrong requirement, the statement stays a draft and the disagreement becomes a finding. A test with no plan case (under `NO-TRACE:`) carries no statement: there is no requirement to confirm it against, so a draft there would stay open for good. Before giving an untraced test a new case, look for an ID it carried before (`git log -S '<old title words>' -- <file>`): restoring it beats a new number.
  - It is a comment because Vitest has no static per-test metadata: its annotations (`context.annotate`) exist only at run time. A comment can be read by lint and the status script without running the test.

## 6. Body

- **Arrange, act, assert**, in that order and visible in the test. One act per test. A blank line between the parts helps.
- **Complete and concise.** The test holds everything needed to understand it and nothing that isn't. Hooks build the unit and its collaborators; values the assertion depends on are set in the test, not hidden in a hook or helper.
- **Readable over DRY.** Repeat a line rather than hide the point of a test in a helper. Helpers build things; they don't assert. The assertion that proves the behavior is in the test body.
- **No logic in tests.** No `if`, loops or `try/catch` around assertions. Several inputs become `it.each` or `it.for` rows, each its own test.
- **Strict assertions:**
  - `toStrictEqual` over `toEqual`;
  - `toBe(true)` and `toBe(false)` over `toBeTruthy()` and `toBeFalsy()`;
  - `toBeDefined()` only together with an assertion on the value;
  - `toThrow` with the expected message or error;
  - call assertions with their arguments (`toHaveBeenCalledWith`, `toHaveBeenCalledExactlyOnceWith`).
- **Clear failure messages.** When a bare assertion's failure wouldn't say why (a status code, a boolean), pass the message as `expect`'s second argument: `expect(run.status, run.stderr).toBe(0)`.
- **Async.** Every assertion on a promise is awaited: `await expect(p).rejects.toThrow('…')`. When a rejection must be attached before the action that causes it, start it first and await it after, with a disable comment saying so. A promise a test starts and doesn't wait for is marked `void` with the reason.
- **Time.** No real sleeps. Use fake timers (`vi.useFakeTimers()`, `vi.advanceTimersByTimeAsync`) or wait on a signal (`vi.waitFor`, an event, a resolved promise). A test's speed never decides whether it passes.

## 7. Isolation

- No mutable state shared between tests: each builds its own unit and fakes, in the test or in `beforeEach`.
- A temp folder is created per test (or per file, if only read) and removed in `afterEach`/`afterAll`.
- Never use the user's real files, folders or settings, even read-only. Paths come from the test's temp folder, never from a home folder.
- Every test passes alone and in any order. The suite is shuffled at the gates to prove it (profile).
- A test never shows, raises or focuses a window, and never enters fullscreen.

## 8. Components

Render the component and use it the way a person would, with Testing Library:

- **Query by what a person perceives**, in Testing Library's priority order: `getByRole` first, then `getByLabelText`, `getByPlaceholderText`, `getByText` and `getByDisplayValue`; `getByTestId` only when none of those can find the element. Use `screen` for queries.
- **Act through `userEvent`** (click, type, keyboard), not by calling handlers or dispatching synthetic events directly.
- **Assert what is shown** with the jest-dom matchers (`toBeVisible`, `toHaveTextContent`, `toBeDisabled`), not on component state, props, class names or DOM structure.
- Stores and IPC are set up through their real modules or the project's fakes, as for any unit.

Until a component area moves to Testing Library (the profile lists the areas that have), new tests in it still follow these rules with the area's existing helper, querying by role or label where it can.

## 9. Skips

- A test is skipped only for its platform or an optional capability: `it.skipIf(<condition>)` or `describe.skipIf`, with the reason in a comment or in the condition's name.
- A row or test that means "nothing" leaves the call out; it doesn't call with an empty value (`onData(id, '')` is still output). Split it into its own test rather than branch inside the row.
- A known bug is not a skip. Fix it, or record it as a finding with a failing test kept out of the run by a skip that names the finding, on the line above: `// eslint-disable-next-line vitest/no-disabled-tests -- known bug, finding <ID>`. Use the finding's register ID, never a batch's provisional one.
- No `.only`, no commented-out tests, no `.todo` left in a shipped file.

## 10. Lint and settings

The ESLint config for test files (profile) runs `@vitest/eslint-plugin`, the type-aware promise rules, `eslint-plugin-testing-library` for component tests, and the project's own rules for headers, case IDs and requirement statements (`unit/purpose-header`, `unit/case-id`, `unit/requirement`) and for assertions inside loops (`no-restricted-syntax`, §6). Source-text reads and mocks of project modules are flagged by the status command for the reviewer, since some are justified. A file is done when it lints with zero warnings. A deliberate exception is a line-level disable that says why:

```ts
// eslint-disable-next-line vitest/valid-expect -- the rejection must be attached before stop() settles it
const rejected = expect(run).rejects.toThrow('stopped')
```

The rules that are off, and why, are recorded next to the config. The Vitest settings the suite relies on (restoring mocks, unstubbing, requiring assertions) are in the profile.

## 11. Smells

Each smell the research catalogs name is caught by a lint rule, by the status script or by the reviewer (alignment check). The mapping:

| Smell | Caught by |
| --- | --- |
| No assertion (Unknown Test) | `vitest/expect-expect`, the `requireAssertions` setting |
| Assertion Roulette (many unexplained assertions) | Reviewer (B7); messages on bare assertions (§6) |
| Eager Test (several behaviors in one test) | Reviewer (B7) |
| Conditional Test Logic | `vitest/no-conditional-in-test`, `no-conditional-expect`, `no-conditional-tests` |
| Sleepy Test | Status script (sleep count); reviewer |
| Mystery Guest (outside data) | Status script (source-text and home-path reads); reviewer (B3) |
| Excessive mocking / mocking internals | Status script (mock-target count); reviewer (B3) |
| Change-detector (interaction over state) | Status script (call-assertion count); reviewer (B2, B4) |
| Swallowed failure (empty catch) | `no-empty`; reviewer |
| Redundant or duplicate test | Reviewer (B10) |
| Weak assertion | `prefer-strict-boolean-matchers`, `prefer-strict-equal`, `no-restricted-matchers` |
| Missing await | `no-floating-promises`, `vitest/valid-expect` |
| Disabled or focused test | `vitest/no-disabled-tests`, `no-focused-tests`, `no-commented-out-tests` |
