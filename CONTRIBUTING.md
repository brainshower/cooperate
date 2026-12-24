# Contributing to CoOperate

Thanks for your interest in contributing! This guide explains how we work so that your time is well spent and nobody is surprised by the outcome.

Please read the [contribution workflow](#contribution-workflow) before writing code. The short version: **talk to us before you build anything non-trivial.** It saves everyone the frustration of a finished pull request getting turned down.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Contribution workflow

CoOperate is an opinionated product with a specific direction. To keep that direction coherent, we ask that you follow these steps.

### 1. Open an issue first

For anything beyond a small fix, **start with an issue**, not a pull request. Describe:

- the problem you want to solve, or the feature you want to add
- why it belongs in CoOperate (the use case, not just the mechanism)
- roughly how you imagine it working

This lets us agree on the *what* and the *shape* before you spend hours on the *how*.

You can skip the issue for small changes: typos, broken links, obvious one-line bug fixes, doc tweaks. When in doubt, open an issue anyway. It is faster than a rejected pull request.

### 2. Say if you want to build it yourself

In the issue, tell us if you'd like to implement it. If you do:

- A maintainer will respond with a "go ahead", a "let's adjust the approach first", or a "this isn't a direction we want to take".
- Once a maintainer gives you the go-ahead and assigns the issue to you, **it's yours**. You own the implementation and can open a pull request when it's ready.
- If you don't want to build it, that's completely fine. File the issue anyway so it's on the radar.

Please wait for the go-ahead before starting on larger work. An assigned issue is your signal that a pull request is wanted and will be seriously reviewed.

### 3. Open the pull request

Once the issue is approved and assigned to you, build it and open a pull request. Link it back to the issue (`Closes #123`).

### Why we work this way

We would rather say "not yet" in a one-paragraph issue than decline a polished pull request you spent a weekend on. A rejected idea at the issue stage costs you a few minutes; a rejected pull request costs you real work. If something still gets declined after discussion, it's about fit and direction, never about the quality of your work.

## Development setup

### Prerequisites

- [Node.js](https://nodejs.org/) 22, version 22.13 or later (`.nvmrc` names the version we use). Node 23 and later aren't supported yet.
- npm, which comes with Node.
- **macOS:** the Xcode command-line tools (`xcode-select --install`), for the native modules and code signing.
- **Linux:** `node-pty` has no prebuilt binaries for Linux, so it compiles from source. Install Python 3 and a C++ toolchain:
  - Debian/Ubuntu: `sudo apt install build-essential python3`
  - Fedora/RHEL: `sudo dnf install @development-tools gcc-c++ make python3`
  - Arch: `sudo pacman -S base-devel python`
- **Windows** isn't supported yet.

### Get the code and run it

Fork the repository, then:

```bash
git clone https://github.com/<you>/cooperate.git
cd cooperate
npm ci
npm run runtime:tarball   # builds the file service for this computer
npm run dev               # the app, with hot reload
```

Re-run `npm run runtime:tarball` after changing anything under `src/runtime/`.

### Scripts

```bash
npm run dev          # development app with hot reload
npm run typecheck
npm run lint
npm test             # unit and integration tests (Vitest)
npm run test:e2e     # end-to-end tests (Playwright)
npm run build        # production build into dist/
```

`npm run dev` saves the terminal's output, including native messages, to `.dev-logs/`. The logs stay on your computer and may contain whatever your terminal shows: review them before sharing.

### Build a Mac app of your own

```bash
caffeinate -dims npm run package:local
```

- It builds for this Mac's processor only, signed ad hoc, not notarized, and never published. No Apple Developer account is needed.
- It takes 5–15 minutes; `caffeinate -dims` keeps the Mac awake meanwhile.
- The last line of the log names the app: `release/mac-arm64/CoOperate.app` on Apple silicon, `release/mac/CoOperate.app` on Intel.
- The build checks itself: the log says `only its built code` for the app's archive, and `codesign --verify --deep --strict <app>` passes.
- Copy the app into `/Applications`. On its first launch after each build, macOS asks for the "CoOperate Safe Storage" keychain item: choose **Always Allow**.

Don't run `npm run package` or `package:mac` without `--local`: those expect a Developer ID and notarization credentials. On Linux, `npm run package:linux` builds an app; it hasn't been tried much yet.

## Making changes

1. Create a branch from `main`.
2. **Write the tests first.** Unit tests sit beside the code (`*.test.ts`), end-to-end tests in `e2e/`. Run them and see them fail for the right reason, then write the code until they pass. A bug fix starts with a test that reproduces the bug.
3. Run the checks before you push: `npm run typecheck`, `npm run lint`, and the tests for what you touched. The full end-to-end suite is slow; run the specs you changed.
4. Commit with a clear message that says what changed and why.

### Working with a coding agent

[`AGENTS.md`](AGENTS.md) is the guide for coding agents: commands, architecture and the rules the code follows. The skills it names, for writing unit and end-to-end tests, are in [`.agents/skills/`](.agents/skills/); Claude Code finds them through `.claude/skills`. Whoever opens the pull request is responsible for every line in it, however it was written.

## Pull requests

- **One feature or fix per pull request.** Keep it focused and reviewable. If a change is large, split it, or check with us how to stage it.
- **Link the issue** it resolves (`Closes #123`).
- **Describe what changed and why.** The "why" matters more than the "what".
- **Include screenshots or a short clip for any change people can see.**
- **Add or update tests** when you change behavior.
- **Don't bundle unrelated changes.** No drive-by reformatting, dependency bumps or refactors mixed into a feature.
- Expect review feedback. A few rounds of back and forth is normal and is not a sign anything is wrong.

### What happens after you open a pull request

- A maintainer will review it. We try to be timely, but this is a small team, so please be patient.
- We may ask for changes, suggest a different approach, or occasionally decide it isn't the right fit even after an approved issue (for example, if the implementation reveals a problem we didn't foresee). If that happens, we will explain why.
- Once it's approved and the checks pass, a maintainer merges it.

## Code style

- TypeScript in strict mode; React function components with hooks; zustand for state; Tailwind for styling.
- Text people see comes from the translation files, never from strings in the code. `npm run lint` checks it.
- Match the style of the surrounding code, and keep it simple: no abstraction the change doesn't need.

## Reporting bugs

Use the [bug report form](https://github.com/planoramadesign/cooperate/issues/new/choose). A bug report doesn't need the issue-first flow above. Security problems are reported privately: see [SECURITY.md](SECURITY.md).

## Questions

If you're unsure whether something fits, or how to approach it, ask in [Discussions](https://github.com/planoramadesign/cooperate/discussions) before writing code. Asking early is always welcome.

## License

CoOperate is licensed under the [Apache License 2.0](LICENSE).

Before we can merge your first pull request, you sign the [Individual Contributor License Agreement](docs/cla/individual.md). A check on the pull request asks you to, and you sign once. You keep the copyright in your contributions; the agreement gives Planorama Labs LLC and everyone who receives CoOperate a license to use them. If you contribute for your employer, the employer signs the [Corporate Contributor License Agreement](docs/cla/corporate.md) as well.
