// Builds the UI kit for extension panels (Extensions REQ-022) into
// dist/extension-kit: one ES module per import name the artifact frame offers
// (src/artifact-frame/modules.ts, read through src/extension-kit/kitModules.ts),
// shared chunks so every import sees one React, the Tailwind browser runtime,
// the frame's Tailwind theme block, and kit.json (import name → built file).
// The extension proxy serves these under /ext/<token>/__kit/. Built from the
// frame's own sources with the frame's own bundle options: one tree, not a copy.
// Run from electron.vite.config.ts for both `npm run build` and dev.
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { frameBundleOptions, frameDir, tailwindRuntime } from './buildArtifactFrame.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const kitDir = path.join(root, 'src/extension-kit')
const require = createRequire(path.join(root, 'package.json'))

/** The kit's TypeScript sources (the name list, the head markup), loaded here.
 *  The frame's `import('…')` loaders are kept as written, never followed. */
export async function kitSources() {
  const { outputFiles } = await build({
    stdin: { contents: `export * from './kitModules'\nexport * from './kitHead'`, resolveDir: kitDir, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'warning',
    plugins: [{
      name: 'keep-loaders',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => args.kind === 'dynamic-import' ? { path: args.path, external: true } : undefined)
      },
    }],
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

/** Whether esbuild will bundle `specifier` as CommonJS, and where it lives. A
 *  CommonJS package (React) has no static exports, so its entry lists them. */
async function commonJsFile(specifier) {
  let file
  await build({
    stdin: { contents: `import ${JSON.stringify(specifier)}`, resolveDir: root },
    bundle: true,
    write: false,
    platform: 'browser',
    logLevel: 'silent',
    plugins: [{
      name: 'where',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, async args => {
          if (args.pluginData) return undefined
          file = (await builder.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, pluginData: true })).path
          return { path: args.path, external: true }
        })
      },
    }],
  })
  if (!file) throw new Error(`extension kit: cannot resolve ${specifier}`)
  const { metafile } = await build({ entryPoints: [file], bundle: false, write: false, metafile: true, outdir: 'unused', logLevel: 'silent' })
  return Object.values(metafile.inputs)[0].format === 'esm' ? null : file
}

/** The entry module for one import name: everything the frame's module has,
 *  and a default export shaped like the frame's (`default`, else the module). */
export async function kitEntrySource(specifier) {
  const from = JSON.stringify(specifier)
  const isPackage = !specifier.startsWith('.') && !specifier.startsWith('artifact-shadcn/')
  const commonJs = isPackage ? await commonJsFile(specifier) : null
  if (commonJs) {
    const names = Object.keys(require(commonJs)).filter(name => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default' && name !== '__esModule')
    return `import module from ${from}\nexport default module\nexport const { ${names.join(', ')} } = module\n`
  }
  return `import * as module from ${from}\nexport * from ${from}\nconst orItself = found => ('default' in found ? found.default : found)\nexport default orItself(module)\n`
}

/** The kit's build options: one entry per import name. The third-party notices read its metafile too. */
export async function kitBuildOptions({ outDir, minify }) {
  const { KIT_MODULE_NAMES, kitModuleSource, kitModuleFile } = await kitSources()
  const entries = new Map()
  for (const name of KIT_MODULE_NAMES) entries.set(name, await kitEntrySource(kitModuleSource(name)))
  const options = frameBundleOptions({ outDir, minify })
  return {
    ...options,
    entryPoints: KIT_MODULE_NAMES.map(name => ({ in: `kit-entry:${name}`, out: kitModuleFile(name).replace(/\.js$/, '') })),
    plugins: [...options.plugins, {
      name: 'extension-kit-entries',
      setup(builder) {
        builder.onResolve({ filter: /^kit-entry:/ }, args => ({ path: args.path.slice('kit-entry:'.length), namespace: 'kit-entry' }))
        // Resolved from the frame folder, as modules.ts writes them.
        builder.onLoad({ filter: /.*/, namespace: 'kit-entry' }, args => ({ contents: entries.get(args.path), resolveDir: frameDir, loader: 'js' }))
      },
    }],
  }
}

export async function buildExtensionKit({ outDir = path.join(root, 'dist/extension-kit'), minify = true, clean = false } = {}) {
  const { KIT_MODULE_NAMES, kitModuleFile, tailwindThemeBlock } = await kitSources()
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  await build(await kitBuildOptions({ outDir, minify }))
  copyFileSync(tailwindRuntime, path.join(outDir, 'tailwind.js'))
  writeFileSync(path.join(outDir, 'theme.css'), tailwindThemeBlock(readFileSync(path.join(frameDir, 'index.html'), 'utf8')))
  writeFileSync(path.join(outDir, 'kit.json'), JSON.stringify({
    modules: Object.fromEntries(KIT_MODULE_NAMES.map(name => [name, kitModuleFile(name)])),
    tailwind: 'tailwind.js',
    theme: 'theme.css',
  }))
  return outDir
}

/** electron-vite plugin: build the kit once per main-process build. */
export function extensionKitPlugin() {
  let built = null
  return {
    name: 'extension-kit',
    async buildStart() {
      built ??= buildExtensionKit({ clean: process.env.CATE_CLEAN_BUILD === '1' })
      await built
    },
    watchChange(id) {
      if (id.startsWith(frameDir) || id.startsWith(kitDir)) built = null
    },
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const started = Date.now()
  buildExtensionKit({ minify: !process.argv.includes('--dev'), clean: process.argv.includes('--clean') })
    .then(out => console.log(`extension kit → ${out} (${Date.now() - started} ms)`))
}
