# Finding entry

Every finding the review can't close on the spot becomes an entry in the register's **Findings** section. Each entry is self-contained: someone who hasn't seen the review can decide on it, and the Resolve workflow can act on it, from the entry alone.

## Format

```markdown
### UNIT-NNN — <file>:<line> — <short problem statement>

| Field | Value |
|---|---|
| Test(s) | `<full test title>` (or "file-wide") |
| Type | Test fix · Rewrite · Plan fix · Wrong layer · Duplicate · Product question · Flake |
| Severity | Blocker · Major · Minor |
| Check | <alignment-check item(s), e.g. B2, B4> |
| Status | Open |
| Decision | — |

**Problem.** What is wrong, in one or two sentences, in terms of the behavior the test should prove.

**Evidence.**
- *Standard:* the rule it breaks (`standard.md` §n), quoted briefly.
- *Code:* what the source under test actually does: the file(s) and lines read (`src/…/x.ts:120-140`), and how that bears on the test.
- *Patterns:* how other tests or the shared fakes handle the same thing (`src/…/y.test.ts:NN`, a fake named in the profile), or "no existing pattern".
- *Docs:* the Test Plan case and requirement text the test should prove (path §section), for a traced test.
- *History:* the commit that shaped the test or the code, if it explains the current shape.
- *Run/lint/mutation:* any run, lint or mutation output that shows the problem (summarized, never pasted wholesale): a surviving mutant, a failing shuffle, a warning.

**Options.**
1. <option> — consequence.
2. <option> — consequence.

**Recommendation.** Option N, because <reasons tied to the evidence>. The concrete change: <what will be edited, where — the new assertion, the fake to use, the public call to test through, the lint rule that replaces a source-text test>. Confidence: High · Medium · Low (and what would raise it).

**Resolution.** *(added by the Resolve workflow — never edited by the review)*
```

## Rules

- **IDs** are `UNIT-NNN`, zero-padded, sequential across the whole register, never reused and never renumbered.
- **Severity:**

  | Severity | Meaning |
  | --- | --- |
  | **Blocker** | The test passes but doesn't prove its behavior (vacuous assertion, the behavior isn't asserted, a surviving mutant in the code it claims to cover), or the test is wrong about what the code should do |
  | **Major** | A change-detector test that would pass with the behavior broken or fail on a harmless refactor; the test proves only part of its behavior; documentation and test disagree; a required failure case is missing; a diagnosed flake |
  | **Minor** | Wrong layer or duplicate where the test still works; plan wording; a mock of a project module that should be justified or replaced by a shared fake while the test still proves its behavior (Test fix or Rewrite) |

  Severity follows the effect on the proof, not the Type: a Rewrite whose test still proves its behavior is Minor.

- **New case IDs in a recommendation** are written as "the next free number in <plan>"; Resolve assigns the numbers once.
- **Scope a recommendation to the batch.** If the right change applies beyond the batch's files (a new shared fake, a new lint rule), say so, recommend it for the batch's files, and note the rest for their own batches.
- **Every finding has a recommendation.** If the evidence isn't enough, say what is missing, give a provisional recommendation and mark confidence Low.
- **Recommendations follow the standard and the existing code.** Prefer a shared fake the project already has over a new one, and the pattern the suite already uses for the same situation over a new pattern.
- **Product questions** say what the code does today, what the requirement says, and which one the recommendation trusts.
- **Status** values: `Open` → `Decided` → `Fixed`. Also `Won't fix` (only the user sets it, with the reason) and `Superseded` (names the replacing finding). A finding is never deleted.
- **Decision** records who decided, when, and what: `Approved (as recommended)`, `Approved option N`, `Changed: <instruction>`, or `Won't fix: <reason>`.

## Resolution annotation

Added by the Resolve workflow beneath the entry:

```markdown
**Resolution (<date>).** <what was changed, files and lines> · Commit: `<sha>` or "uncommitted" · Verified: status `ok`; `<file>` passed <n>/<n>; <break-it or mutation record> · Status → Fixed
```

A resolution that couldn't be completed records why and leaves the status `Decided`, or adds a new finding (and marks this one `Superseded`) if the problem turned out to be different.
