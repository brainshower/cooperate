// Builds the artifact frame (src/artifact-frame) into dist/artifact-frame:
// index.html, frame.js and its lazy chunks, and the bundled Tailwind browser
// runtime. Everything an artifact can use ships here, so the frame never
// fetches anything (Artifacts REQ-002, REQ-003). Run from electron.vite.config.ts
// for both `npm run build` and dev.
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { licenseHeadersEsbuildPlugin } from './licenseHeaders.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const frameDir = path.join(root, 'src/artifact-frame')

/** The bundled shadcn sources are written for React 19, where a function
 *  component receives `ref` as an ordinary prop. The frame runs React 18, which
 *  drops a ref given to a plain function component, so a `Button` used as a
 *  trigger (`<PopoverTrigger asChild><Button/>`) would never tell the pop-up
 *  where it is. The files on disk stay as upstream ships them; this adds, to
 *  the built copy only, a wrapper that hands each component its ref as a prop. */
export function withForwardedRefs(source) {
  // Keep the pinned component source unchanged and adapt only its root.
  if (source.includes('<ContextMenuPrimitive.Root ')) {
    source = source.replace('<ContextMenuPrimitive.Root ', '<CanvasContextMenuRoot ') +
      '\nimport { CanvasContextMenuRoot } from "../../components/CanvasContextMenuRoot"\n'
  }
  // Each submenu needs its own unscaled positioning wrapper. Otherwise it
  // inherits its parent's inverse zoom and gets compensated a second time.
  source = source.replace(/<((?:ContextMenu|DropdownMenu|Menubar)Primitive)\.SubContent\s[\s\S]*?\/>/g,
    '<$1.Portal>$&</$1.Portal>')
  // Item-aligned selects cache the trigger geometry at mount. Popper tracks
  // changes in the open list's size and flips it when it hits the guest edge.
  if (source.includes('<SelectPrimitive.Content')) source = source.replace('position = "item-aligned"', 'position = "popper"')
  const components = [...new Set([...source.matchAll(/^function ([A-Z][A-Za-z0-9]*)\s*[(<]/gm)].map(match => match[1]))]
  if (!components.length) return source
  return `${source}
import { forwardRef as __forwardRef } from "react"
const __withRef = Component => Object.assign(__forwardRef((props, ref) => Component(ref ? { ...props, ref } : props)), { displayName: Component.name })
${components.map(name => `${name} = __withRef(${name})`).join('\n')}
`
}

/** `cn`, `@/lib/utils` and the shadcn import paths, so the upstream sources build unmodified. */
export const frameAliases = {
  name: 'artifact-frame-aliases',
  setup(builder) {
    builder.onLoad({ filter: /[\\/]artifact-frame[\\/]shadcn[\\/]ui[\\/][a-z-]+\.tsx$/ }, args =>
      ({ contents: withForwardedRefs(readFileSync(args.path, 'utf8')), loader: 'tsx' }))
    builder.onResolve({ filter: /^cn$/ }, () => ({ path: path.join(frameDir, 'cn.ts') }))
    builder.onResolve({ filter: /^@\/lib\/utils$/ }, () => ({ path: path.join(frameDir, 'shadcn/lib/utils.ts') }))
    builder.onResolve({ filter: /^(artifact-shadcn|@\/registry\/new-york-v4\/ui|@\/components\/ui)\/[a-z-]+$/ }, args =>
      ({ path: path.join(frameDir, 'shadcn/ui', `${args.path.split('/').pop()}.tsx`) }))
  },
}

/** How the frame's sources are bundled. The extension kit (buildExtensionKit.mjs)
 *  bundles the same sources the same way. */
export function frameBundleOptions({ outDir, minify }) {
  return {
    absWorkingDir: root,
    metafile: true,
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    minify,
    jsx: 'automatic',
    chunkNames: 'chunks/[name]-[hash]',
    define: { 'process.env.NODE_ENV': '"production"' },
    // Libraries' legal comments (/*! … */) stay, at the end of each file; elkjs's
    // headers are made legal comments (licenseHeaders.mjs, EPL-2.0 §3.3).
    legalComments: 'eof',
    logLevel: 'warning',
    plugins: [frameAliases, licenseHeadersEsbuildPlugin],
  }
}

/** The Tailwind browser runtime the frame and the extension kit both ship. */
export const tailwindRuntime = path.join(root, 'node_modules/@tailwindcss/browser/dist/index.global.js')

/** The frame's whole build: its options and entry. The third-party notices read its metafile too. */
export function frameBuildOptions({ outDir, minify }) {
  return { ...frameBundleOptions({ outDir, minify }), entryPoints: { frame: path.join(frameDir, 'main.tsx') } }
}

export async function buildArtifactFrame({ outDir = path.join(root, 'dist/artifact-frame'), minify = true, clean = false } = {}) {
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const { metafile } = await build(frameBuildOptions({ outDir, minify }))
  copyFileSync(path.join(frameDir, 'index.html'), path.join(outDir, 'index.html'))
  copyFileSync(tailwindRuntime, path.join(outDir, 'tailwind.js'))
  writeFileSync(path.join(outDir, 'modules.json'), JSON.stringify(frameModules(metafile, outDir)))
  return outDir
}

/** Which built file imports which, and the source each lazy chunk was built
 *  from. Export HTML (REQ-022.5) reads it to inline the frame and only the
 *  libraries an artifact uses. Paths are relative to the frame folder. */
function frameModules(metafile, outDir) {
  const local = file => path.relative(outDir, path.resolve(root, file)).split(path.sep).join('/')
  const files = {}
  for (const [file, output] of Object.entries(metafile.outputs)) {
    if (!file.endsWith('.js')) continue
    files[local(file)] = {
      ...(output.entryPoint ? { source: output.entryPoint } : {}),
      imports: output.imports.filter(entry => !entry.external).map(entry => ({ file: local(entry.path), ...(entry.kind === 'dynamic-import' ? { lazy: true } : {}) })),
    }
  }
  return { entry: 'frame.js', files }
}

/** electron-vite plugin: build the frame once per main-process build. */
export function artifactFramePlugin() {
  let built = null
  return {
    name: 'artifact-frame',
    async buildStart() {
      built ??= buildArtifactFrame({ clean: process.env.CATE_CLEAN_BUILD === '1' })
      await built
    },
    watchChange(id) {
      if (id.startsWith(frameDir)) built = null
    },
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  buildArtifactFrame({ minify: !process.argv.includes('--dev') }).then(out => console.log(`artifact frame → ${out}`))
}
