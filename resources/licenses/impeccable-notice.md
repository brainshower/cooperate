# Notice

This skill is a derivative work of **Impeccable** by Paul Bakaus.

- **Original work:** https://github.com/pbakaus/impeccable (the `skill/` folder: `SKILL.src.md` and
  `skill/reference/`), at commit `acb4cfe14470b1fdf51e855431af618d936b7db8`.
- **Copyright:** Copyright 2025 Paul Bakaus.
- **License:** Apache License 2.0. A copy is in `impeccable.txt`, beside this file. This derivative is
  distributed under the same license.

## What was changed

The design knowledge was extracted from the original skill and its reference files and reorganised
into a standalone skill that has no dependency on Impeccable's tooling.

**Kept, reworded and regrouped:** the core principles, the four modes and their rules
(`mode-operate`, `mode-read`, `mode-persuade`, `operate`), the craft floor and its bans, the new-work
direction process and its colour, typeface and calibration guidance (`new-work`, `shape`), and the
layout, typography, colour, motion, UX-copy, hardening, onboarding, responsive, critique (heuristic
scoring, cognitive load, personas, severity), audit, distill, quieter, bolder, delight, overdrive
and polish guidance.

**Removed:** the `impeccable` CLI and every command that depends on it (context loading, the design
detector, `concept-seed` and its rolls, decision pages, comp generation and measurement, build-phase
gates, plates, asset provenance, critique and audit storage, hooks, doctor, pin, foundations, live
mode, generate); the slash-command routing; the PRODUCT.md and DESIGN.md file conventions and the
`init`, `document` and `extract` workflows; the native iOS and Android references (whose content is
itself derived from ehmo's `platform-design-skills`, MIT, and is not included here); harness- and
model-specific notes; and most of `optimize` (front-end performance engineering) beyond what the
audit's performance dimension keeps.

**Added:** `references/cate-medium.md`, which maps the guidance onto CoOperate artifacts and
extensions (a fixed, switchable theme; base shadcn/ui components; no network or font loading; panel
widths; house rules for interface text and empty states; status without success or warning tokens;
chart defaults; a narrow-panel persona). It is new material, not from the original.

## Where it is used here

`resources/skills/cooperate-design/` (its `SKILL.md` and both files in `references/`) adapts text from Design
Sense, the derivative described above: the modes, the cognitive-load checklist and working-memory
rule from the critique guidance, the craft floor and its bans, the states, UX-copy, layout and
motion guidance, and the house rules and self-review of `references/cate-medium.md`, reworded and
combined with CoOperate's own design system. It is distributed under the same license.
