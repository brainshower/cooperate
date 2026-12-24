// =============================================================================
// Stage the in-terminal CLI for the runtime tarball (REQ-006). The command name
// comes from the brand registry (`pinned.cliCommand`, X below):
//
//   <stageDir>/X/dist/cli.cjs     bundled CLI (single self-contained CJS file)
//   <stageDir>/X/bin/X            POSIX launcher → bundled node
//   <stageDir>/X/bin/X.cmd        Windows launcher → bundled node
//
// The launchers are built from the two files in src/cli/bin (a POSIX one and a
// .cmd one) with their brand tokens filled. A test passes a swapped `brand`; the bundle then reads that
// registry too, so its help names the swapped command.
// =============================================================================

import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { applyBrandTokens, BRAND } from './brand.mjs'

/** The staged CLI's paths, relative to the stage folder. */
export function cliStageLayout(brand = BRAND) {
  const command = brand.pinned.cliCommand
  return {
    folder: command,
    cli: path.join(command, 'dist', 'cli.cjs'),
    launcher: path.join(command, 'bin', command),
    windowsLauncher: path.join(command, 'bin', `${command}.cmd`),
  }
}

/** Serve `brand` in place of resources/brand/brand.json inside the bundle. */
function brandRegistryPlugin(brand) {
  return {
    name: 'brand-registry',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /[\\/]brand[\\/]brand\.json$/ }, () => ({ contents: JSON.stringify(brand), loader: 'json' }))
    },
  }
}

/** How the CLI is bundled. The third-party notices read its metafile too. */
export function cliBuildOptions({ stageDir, repoRoot, nodeTarget, brand = BRAND }) {
  return {
    entryPoints: [path.join(repoRoot, 'src', 'cli', 'workspaceCli.ts')],
    outfile: path.join(stageDir, cliStageLayout(brand).cli),
    platform: 'node',
    format: 'cjs',
    bundle: true,
    target: nodeTarget,
    logLevel: 'warning',
    plugins: [brandRegistryPlugin(brand), {
      name: 'journal-tool',
      setup(builder) {
        builder.onResolve({ filter: /harness-journal\.mjs$/ }, () => ({ path: './harness-journal.mjs', external: true }))
      }
    }],
  }
}

/** Stage the CLI into `<stageDir>/<cliCommand>/`. Returns the staged folder. */
export async function stageCateCli({ stageDir, repoRoot, nodeTarget, brand = BRAND }) {
  const layout = cliStageLayout(brand)
  const outRoot = path.join(stageDir, layout.folder)
  rmSync(outRoot, { recursive: true, force: true })
  mkdirSync(path.join(outRoot, 'dist'), { recursive: true })
  mkdirSync(path.join(outRoot, 'bin'), { recursive: true })

  await build(cliBuildOptions({ stageDir, repoRoot, nodeTarget, brand }))

  copyFileSync(path.join(repoRoot, 'scripts', 'harness-journal.mjs'), path.join(outRoot, 'dist', 'harness-journal.mjs'))

  const shimSrc = path.join(repoRoot, 'src', 'cli', 'bin')
  // The two source launchers (named after the command when the repo was last
  // renamed): the POSIX one has no extension, the Windows one ends in .cmd.
  // Found by kind, not by name, so a registry swap still stages them.
  const shims = readdirSync(shimSrc)
  const posixShim = shims.find((name) => !path.extname(name))
  const windowsShim = shims.find((name) => name.endsWith('.cmd'))
  if (!posixShim || !windowsShim) throw new Error(`src/cli/bin must hold a POSIX launcher and a .cmd launcher (found: ${shims.join(', ')})`)
  const launcher = path.join(stageDir, layout.launcher)
  writeFileSync(launcher, applyBrandTokens(readFileSync(path.join(shimSrc, posixShim), 'utf8'), brand))
  chmodSync(launcher, 0o755)
  writeFileSync(path.join(stageDir, layout.windowsLauncher), applyBrandTokens(readFileSync(path.join(shimSrc, windowsShim), 'utf8'), brand))
  return outRoot
}
