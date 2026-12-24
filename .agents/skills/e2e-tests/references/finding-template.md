# Finding entry

Every finding the review cannot close on the spot becomes an entry in the register's
**Findings** section. Each entry is self-contained: someone who has not seen the review
can decide on it, and the Resolve workflow can act on it, from the entry alone.

## Format

```markdown
### E2E-NNN — <file>:<line> — <short problem statement>

| Field | Value |
|---|---|
| Test | `<full test title>` |
| Type | Test fix · Plan fix · Wrong layer · Duplicate · Untraceable · Product question · Flake |
| Severity | Blocker · Major · Minor |
| Check | <alignment-check item(s), e.g. B3, C1> |
| Status | Open |
| Decision | — |

**Problem.** What is wrong, in one or two sentences, in terms of the test's objective.

**Evidence.**
- *Standard:* the rule it breaks (`standard.md` §n), quoted briefly.
- *Code:* what the app actually does — the source file(s) and lines read
  (`src/…/X.tsx:120-140`), and how that bears on the test.
- *Patterns:* how other specs or fixtures handle the same thing
  (`e2e/<other>.spec.ts:NN`, `fixtures/<f>.ts`), or "no existing pattern".
- *Docs:* the Test Plan case and requirement text it should prove (path §section).
- *History:* the commit that introduced the test or the relevant code, if it explains
  the current shape (`git log -L` / `git blame`).
- *Run/lint:* any run or lint output that shows the problem (summarised, never pasted
  wholesale).

**Options.**
1. <option> — consequence.
2. <option> — consequence.

**Recommendation.** Option N, because <reasons tied to the evidence>. The concrete
change: <what will be edited, where — specific enough to apply: the new assertion,
the moved test, the plan sentence>. Confidence: High · Medium · Low (and what would
raise it).

**Resolution.** *(added by the Resolve workflow — never edited by the review)*
```

## Rules

- **IDs** are `E2E-NNN`, zero-padded, sequential across the whole register, never reused
  and never renumbered.
- **Severity:**
  | Severity | Meaning |
  |---|---|
  | **Blocker** | The test passes but does not prove its objective (vacuous assertion, objective not asserted, the act skips the user path), or the test is wrong about what the app should do |
  | **Major** | The test proves only part of its objective; documentation and test disagree; a required failure/edge case is missing; a diagnosed flake |
  | **Minor** | Wrong layer or duplicate where the test still works; untraceable; plan wording |
- **New case IDs in a recommendation** are written as "the next free number in
  <plan>", not a specific number: several findings may add cases to one plan, and
  Resolve assigns the numbers once.
- **Scope a recommendation to the batch.** If the right change also applies to files
  outside the batch, say so, but recommend applying it to the batch's files; the rest
  are reviewed in their own batches.
- **Every finding has a recommendation.** "Needs a decision" is never enough on its own.
  If the evidence is not enough to recommend, say what is missing, give a provisional
  recommendation, and mark confidence Low.
- **Recommendations follow the standard and the existing code.** Prefer the pattern the
  suite already uses for the same situation over a new one; prefer fixing the test
  over changing the plan when the plan matches the code and the requirement; prefer
  changing the plan when the code and requirement agree and only the plan is stale.
- **Product questions** say what the app does today (from the code), what the
  requirement says, and which one the recommendation trusts.
- **Status** values: `Open` → `Decided` (a decision is recorded) → `Fixed` (Resolve
  applied and verified it). Also `Won't fix` (only the maintainer can set it, with a reason)
  and `Superseded` (names the replacing finding). A finding is never deleted.
- **Decision** records who decided, when, and what: `Approved (as recommended)`,
  `Approved option N`, `Changed: <instruction>`, or `Won't fix: <reason>`.

## Resolution annotation

Added by the Resolve workflow beneath the entry:

```markdown
**Resolution (<date>).** <what was changed, files and lines> · Commit: `<sha>` or
"uncommitted" · Verified: lint clean; `<spec>` passed <n>/<n>; seen failing when
<behavior> was broken; <unit test added: path> · Status → Fixed
```

A resolution that could not be completed records why and leaves the status `Decided`,
or adds a new finding (and marks this one `Superseded`) if the problem turned out to be
different.
