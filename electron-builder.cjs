// =============================================================================
// electron-builder configuration.
//
// A JS config (not YAML) so the product name, bundle id, update feed and the
// macOS microphone and Local Network prompts read the brand registry (resources/brand/brand.json) instead of
// being typed here. electron-builder discovers this file by name; no --config
// argument is needed.
// =============================================================================

const brand = require('./resources/brand/brand.json')
const strings = require('./src/shared/i18n/locales/en/main.json')
const windowOnly = require('./scripts/window-only-packages.json').packages

/** A sentence from the English resources with the product name filled in. */
const withAppName = (text) => text.split('{{appName}}').join(brand.name)

module.exports = {
  appId: brand.pinned.appId,
  // The Mac app's programs get a Mach-O UUID of their own before signing, so macOS's
  // Local Network privacy tells CoOperate apart from Electron (REQ-007, GAP-049).
  afterPack: require('./scripts/macExecutableIds.cjs').afterPack,
  productName: brand.name,
  directories: {
    output: 'release',
  },
  // What goes into app.asar: the built code and package.json, nothing else from
  // this folder. electron-builder adds the production node_modules on its own.
  // Everything the packaged app reads from disk outside dist/ (the agent profile,
  // bundled add-ons, skills, the runtime tarball, the window icon, licenses)
  // ships under extraResources below, so build leftovers (dist-runtime/'s old
  // tarballs, test temp folders), logs, sources, docs and vendor/ (build inputs;
  // the deck worker already contains that library code) stay out.
  //
  // A local build (scripts/package.mjs --local) keeps earlier builds' files in
  // dist/, so a dev copy running from it keeps working. It stages only the
  // files its own build wrote in dist-package/ and names that folder here, so
  // the app carries this build's code alone.
  // dist/native/ is always packed from dist/ itself: asarUnpack below matches
  // files by the path they come from, and those native binaries must be unpacked.
  files: [
    'package.json',
    ...(process.env.CATE_PACKAGE_DIST
      ? [{ from: process.env.CATE_PACKAGE_DIST, to: 'dist', filter: ['**/*', '!main/**/*.map', '!preload/**/*.map', '!*/bundled-packages.json'] }, 'dist/native/**/*']
      : ['dist/**/*', '!dist/main/**/*.map', '!dist/preload/**/*.map', '!dist/*/bundled-packages.json']),
    // bundled-packages.json: each build's list of the packages it holds, read by
    // scripts/third-party-notices.mjs; the app has no use for it.
    // The main process's and preload's maps stay outside the app: scripts/package.mjs keeps every
    // build's maps in release/source-maps/, where the journal reader finds them (24c REQ-072 AC5a).
    // Libraries' source maps: no use in the app (its own screens' maps in dist/
    // are kept, so crash stacks point at real source lines).
    '!node_modules/**/*.map',
    // Packages only the window uses: its build already holds their code (about 160 MB
    // left out). scripts/packaged-app-check.mjs fails a build whose other code loads one.
    ...windowOnly.map(name => `!node_modules/${name}/**`),
  ],
  // The cate-runtime daemon is NOT bundled in the app. One self-contained
  // tarball per target is built in CI and uploaded to the GitHub release
  // `v<version>`; on connect the remote pulls its own tarball (with a client-side
  // fallback). See runtimeArtifacts.ts + .github/workflows/release.yml.
  //
  // @earendil-works/pi-coding-agent (the agent runtime, ~271MB) is NO LONGER
  // bundled — it's a devDependency, shipped on demand as the cate-pi tarball and
  // run by the runtime (local or remote). See build-pi-tarball.mjs + ensurePi.ts.
  // @earendil-works/pi-ai stays a production dependency (authManager uses /oauth
  // for cate's own login flow) and is unpacked here. The @earendil-works glob now
  // only matches pi-ai + pi-agent-core. Its pure-JS SDK closure (AWS/Google/Mistral/
  // OpenAI, zod, yaml, protobufjs, etc.) is NOT unpacked: it loads fine from inside
  // app.asar. Unpacking the whole tree pushed codesign toward EMFILE on macOS
  // (issue #150) and left ~11k loose sealed files in the bundle, so asarUnpack is
  // kept to the native/WASM floor below.
  asarUnpack: [
    'dist/native/source-file',
    'dist/native/canvas-cursor.node',
    'node_modules/@earendil-works/**',
    'node_modules/.bin/pi',
    'node_modules/.bin/pi.cmd',
    // Native + WASM modules only: these can't be dlopen'd / instantiated from inside
    // app.asar. The pure-JS deps that used to be listed here (the AWS/Google/Mistral/
    // OpenAI SDK closure, zod, yaml, protobufjs, etc.) load fine straight out of the
    // asar, so packing them keeps ~10k loose sealed files out of the bundle.
    'node_modules/node-pty/**',
    // @parcel/watcher (workspace-tree file watching, main process) + its per-platform
    // prebuilt binary packages (@parcel/watcher-<platform>-<arch>[-glibc/musl], each
    // shipping watcher.node). The .node binaries can't be dlopen'd from inside
    // app.asar, so the whole family is unpacked. npm install on the build runner
    // provides the host platform's package.
    'node_modules/@parcel/watcher/**',
    'node_modules/@parcel/watcher-*/**',
    'node_modules/koffi/**',
    'node_modules/fsevents/**',
    'node_modules/ssh2/**',
    'node_modules/cpu-features/**',
    'node_modules/iconv-corefoundation/**',
    'node_modules/@mariozechner/clipboard/**',
    'node_modules/@mariozechner/clipboard-darwin-arm64/**',
    'node_modules/@mariozechner/clipboard-darwin-universal/**',
    'node_modules/@silvia-odwyer/photon-node/**',
    'node_modules/@napi-rs/**',
    'node_modules/@img/**',
    'node_modules/sharp/**',
    'node_modules/pdfjs-dist/**',
    // Required agent-browser native executables. The main process spawns the
    // host-platform binary directly, so it must live outside app.asar.
    'node_modules/agent-browser/bin/agent-browser-*',
  ],
  extraResources: [
    // Test files stay in the source tree: the profile and add-ons ship without them.
    { from: 'src/agent/profile', to: 'agent-profile', filter: ['**/*', '!**/*.test.ts'] },
    // Ship bundled pi extensions (e.g. cate-plan-mode) into the packaged app so
    // installPlanModeExtension can copy them into ~/.pi/agent/extensions/ on
    // first use. The src/ tree itself isn't packaged, so we mirror the files
    // under resources/bundled-addons/.
    { from: 'src/agent/extensions', to: 'bundled-addons', filter: ['**/*', '!**/*.test.ts'] },
    // Ship the cooperate-theme authoring skill so installThemeSkill can copy it into
    // ~/.claude/skills/cooperate-theme/ on first launch.
    { from: 'resources/skills', to: 'skills', filter: ['**/*'] },
    // Ship the runtime daemon tarball(s) so the packaged LOCAL workspace runs the
    // same daemon as remote hosts. Linux/Windows stage one host-arch
    // runtime-host.tgz; macOS stages per-arch runtime-host-<arch>.tgz — release CI
    // stages BOTH x64 (Intel) and arm64, local packaging just the host arch —
    // because one .app can run on either CPU and the daemon's bundled node +
    // node-pty are arch-specific (an arm64 daemon can't exec on Intel → terminal
    // never opens). Resolved at runtime by shippedRuntimeTarball():
    // resources/runtime-host-<arch>.tgz on macOS, resources/runtime-host.tgz
    // elsewhere. The glob copies whatever this runner staged (scripts/package.mjs
    // locally, release.yml in CI) without erroring on arches it didn't build.
    { from: 'dist-runtime', to: '.', filter: ['runtime-host*.tgz'] },
    // Window/taskbar icon loaded at runtime on Windows and Linux (windowFactory.ts).
    { from: 'build/icon.png', to: 'icon.png' },
    // CoOperate's own license (Apache-2.0) and NOTICE (its copyright and the
    // credit to Cate, Apache-2.0 section 4(d)), beside the third-party notices
    // (scripts/third-party-notices.mjs writes them from what ships), which Help →
    // Third-Party Licenses opens, and the hand-kept texts in resources/licenses/ that they
    // are partly built from.
    { from: 'LICENSE', to: 'LICENSE' },
    { from: 'NOTICE', to: 'NOTICE' },
    { from: 'THIRD_PARTY_NOTICES.txt', to: 'THIRD_PARTY_NOTICES.txt' },
    { from: 'resources/licenses', to: 'licenses', filter: ['**/*'] },
  ],
  // The update feed the release services use (src/shared/localBuild.ts). None
  // while the registry names no feed of this fork's own: nothing is published
  // and the app is built without an update config.
  publish: brand.services.updateFeedOwner && brand.services.updateFeedRepo
    ? { provider: 'github', owner: brand.services.updateFeedOwner, repo: brand.services.updateFeedRepo, releaseType: 'release' }
    : null,
  mac: {
    icon: 'build/icon.icns',
    // electron-builder puts Electron's license and Chromium's credits beside the
    // program on Linux and Windows, but not in the macOS app: add them there.
    extraResources: [
      { from: 'node_modules/electron/dist/LICENSE', to: 'LICENSE.electron.txt' },
      { from: 'node_modules/electron/dist/LICENSES.chromium.html', to: 'LICENSES.chromium.html' },
    ],
    category: 'public.app-category.developer-tools',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize: true,
    extendInfo: {
      NSMicrophoneUsageDescription: withAppName(strings.permissions.microphone),
      // Why it reaches the home network: asked the first time it connects to a
      // home-network address (Always-On Server Fixes REQ-007 AC1).
      NSLocalNetworkUsageDescription: withAppName(strings.permissions.localNetwork),
    },
    target: [
      { target: 'dmg', arch: ['x64', 'arm64'] },
      { target: 'zip', arch: ['x64', 'arm64'] },
    ],
  },
  win: {
    icon: 'build/icon.ico',
    // Code signing is driven by CI env vars (CSC_LINK / CSC_KEY_PASSWORD), wired
    // from the WINDOWS_CERTS / WINDOWS_CERTS_PASSWORD repo secrets in
    // .github/workflows/release.yml. With them set, electron-builder signs the
    // nsis installer + the app exe (no SmartScreen "unknown publisher" warning)
    // and uses an RFC-3161 timestamp so the signature outlives the cert. Without
    // them the build is simply unsigned — nothing here forces signing.
    signtoolOptions: {
      rfc3161TimeStampServer: 'http://timestamp.digicert.com',
    },
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'zip', arch: ['x64'] },
    ],
  },
  linux: {
    icon: 'build/icon.png',
    category: 'Development',
    target: [
      { target: 'AppImage', arch: ['x64'] },
      { target: 'deb', arch: ['x64'] },
      { target: 'tar.gz', arch: ['x64'] },
    ],
  },
}
