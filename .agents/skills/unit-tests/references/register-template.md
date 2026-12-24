# Unit Test Review Register

<!-- The review's report and its record. One register for the whole suite.
- Files: one row per test file, generated from the suite's list command (see the profile), so no file is missed. Never delete a row; a file removed from the suite keeps its row with the verdict "Removed" and the commit that removed it.
- Records: verdicts, break-its and mutation runs in the fixed formats below, so the status script can read them.
- Findings: entries in references/finding-template.md format, UNIT-NNN, never renumbered or deleted.
- Batch reports: one dated section per batch, appended at the end of §6; never edited afterwards.
- Summary and Findings index are derived: regenerate them from the rows and entries at the end of every batch. If they disagree with the entries, the entries win. -->

**Generated:** <date> from `<list command>` at commit `<sha>` — <N> files, <M> tests
**Standard:** `.agents/skills/unit-tests/references/standard.md`
**Last updated:** <date>, batch <n>

## 1. Summary

| Area | Files | Reviewed | Conforms | Fixed in review | Findings open | Lint warnings (baseline → now) |
|---|---|---|---|---|---|---|
| <area> | | | | | | |
| **Total** | | | | | | |

**Findings by status:** Open <n> · Decided <n> · Fixed <n> · Won't fix <n> · Superseded <n>

## 2. Awaiting decision

The findings that need the user, most severe first. Each line is enough to decide from; the entry in §4 has the evidence.

| Finding | Severity | Type | Problem | Recommendation | Confidence |
|---|---|---|---|---|---|
| UNIT-NNN | | | | | |

## 3. Findings index

| Finding | File:line | Type | Severity | Status | Decision |
|---|---|---|---|---|---|
| UNIT-NNN | | | | | |

## 4. Findings

<!-- Entries in finding-template.md format, in ID order. -->

## 5. Files

### <area>

| File | Tests | Verdict | Review | Proof | Change made / findings |
|---|---|---|---|---|---|
| `<file>.test.ts` | <n> | <verdict> | `Review: <batch> <commit> <hash>` | `Break-it: …` / `Mutation: …` / — | |

**Record formats** (fixed, so the status script can parse them):

- `Review: <batch> <commit> <hash>`, where `<hash>` is the first 12 characters of the SHA-256 of the file's code without layout or comments, except tool directives such as `eslint-disable`, requirement statements and `Covers:` lines (the status command prints it as `hash`). A later change to the code, or a new disable comment, makes the review stale.
- `Break-it: <commit> <source file(s)> — <what was broken> — <test that failed, file:line>`. One per break-it; several are separated by `;`.
- `Mutation: <commit> <config or source files> — killed <n> / survived <n> / equivalent <n> / no coverage <n>`. Every survivor is either killed by a test added in the same batch or listed as equivalent with its reason in the batch report.
- `Requirement: <test file:line> <REQ or DGAP id> <hash of the requirement text or Design Gaps entry>`, one per ID a confirmed requirement statement names, so a later change to the requirement flags the test.

## 6. Batch reports

<!-- Appended at the end of this section, newest last. Format:

### Batch <n> — <Review | Resolve | Set-up> — <date>

- **Scope:** <files / area / findings>
- **Commit at start:** `<sha>`
- **Results:** <files> files, <tests> tests reviewed — Conforms <n>, Doc fix <n>, Test fix applied <n>, findings raised <n> (Blocker <n>, Major <n>, Minor <n>). *(Resolve: findings resolved <n>, still decided <n>, superseded <n>.)*
- **Status before → after:** <fix / review / ok counts from the status command, for the batch's files>
- **Changes made:** <files changed, one line each>
- **Verification:** lint <clean / n warnings left, why>; tests run: `<file>` <n>/<n> passed …; break-its: <which>; mutation: <config, killed / survived>
- **Equivalent mutants:** <file:line — mutation — why it can't be caught>
- **New findings:** UNIT-NNN … (see §2)
- **Notes:** environment issues, anything a later batch should know
-->
