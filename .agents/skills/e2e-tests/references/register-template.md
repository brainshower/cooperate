# E2E Review Register

<!-- The review's report and its record. One register for the whole suite.
- Tests: one row per test, generated from the suite's list command (see the profile),
  so no test is missed. Never delete a row; a test removed from the suite keeps its
  row with the verdict "Removed" and the commit that removed it.
- Findings: entries in references/finding-template.md format, E2E-NNN, never
  renumbered or deleted.
- Batch reports: one dated section per review, resolve or set-up batch, added at the end
  of §6; never edited afterwards.
- Summary and Findings index are derived: regenerate them from the rows and entries at
  the end of every batch. If they disagree with the entries, the entries win. -->

**Generated:** <date> from `<list command>` at commit `<sha>` — <N> tests in <M> files
**Standard:** `.agents/skills/e2e-tests/references/standard.md`
**Last updated:** <date>, batch <n>

## 1. Summary

| Family | Files | Tests | Reviewed | Conforms | Doc fix | Test fix (applied) | Findings open | Lint warnings (start → now) |
|---|---|---|---|---|---|---|---|---|
| <family> | | | | | | | | |
| **Total** | | | | | | | | |

**Findings by status:** Open <n> · Decided <n> · Fixed <n> · Won't fix <n> · Superseded <n>

## 2. Awaiting decision

The findings that need a maintainer decision, most severe first. Each line is enough to decide from; the
entry in §4 has the evidence.

| Finding | Severity | Type | Problem | Recommendation | Confidence |
|---|---|---|---|---|---|
| E2E-NNN | | | | | |

## 3. Findings index

| Finding | File:line | Type | Severity | Status | Decision |
|---|---|---|---|---|---|
| E2E-NNN | | | | | |

## 4. Findings

<!-- Entries in finding-template.md format, in ID order. -->

## 5. Tests

### <family>

| File:line | Case ID(s) | Objective (one sentence) | Verdict | Change made / finding |
|---|---|---|---|---|
| `<file>.spec.ts:<line>` | | | | |

## 6. Batch reports

<!-- Appended at the end of this section (before §7), newest last. Format: -->

### Batch <n> — <Review | Resolve> — <date>

- **Scope:** <files / families / findings>
- **Commit at start:** `<sha>`
- **Results:** <tests reviewed> reviewed — Conforms <n>, Doc fix <n>, Test fix applied
  <n>, findings raised <n> (Blocker <n>, Major <n>, Minor <n>). *(Resolve: findings
  resolved <n>, still decided <n>, superseded <n>.)*
- **Changes made:** <files changed, one line each>
- **Verification:** lint <clean / n warnings left, why>; specs run: `<spec>` <n>/<n>
  passed …; see-it-fail checks: <which>
- **New findings:** E2E-NNN … (see §2)
- **Notes:** environment issues, anything a later batch should know

## 7. Test Plan per file (optional)

<!-- Where each spec's header should point: the plans that list the file, generated
once when the register is set up; the review confirms or corrects each. -->

| File | Plans that list it |
|---|---|
