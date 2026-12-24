# pptx-ts package

`pptx-ts-5.0.0-cooperate.tgz` is the CoOperate build of pptx-ts 5.0.0
(`f30e4a08db6fa608c6c4b4c7e6ba9d2766c94c14`). The adjacent patch contains the
source changes, regression tests and documentation. The app lockfile pins
the tarball's integrity.

To regenerate it, apply the patch to a clean checkout of that revision.
With Node 26 and the upstream pinned pnpm version, run
`pnpm install --frozen-lockfile`, `pnpm test`, then `pnpm pack`.
Replace the tarball with the packed file and refresh the app's lockfile.

# Standalone Deck Presenter

`deck-presenter-v12.patch` records the changes against the installed version
12 source. The extension lives in `~/.cooperate/apps/deck-presenter`. The patch
includes the panel tests, which run with `node --test test/deck-refresh.test.mjs`
from that folder.
