import { execFileSync } from 'node:child_process'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import buildSourceFile, { buildCanvasCursor } from './scripts/buildSourceFile.mjs'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { cleanBuildRequested, keepRecentBuilds } from './scripts/keepRecentBuilds.mjs'
import { artifactFramePlugin } from './scripts/buildArtifactFrame.mjs'
import { extensionKitPlugin } from './scripts/buildExtensionKit.mjs'
import { bundledPackagesPlugin } from './scripts/bundledPackages.mjs'
import { licenseHeadersVitePlugin } from './scripts/licenseHeaders.mjs'

// Bake the Sentry DSN at build time from the SENTRY_DSN env var. End users
// of a packaged build don't have that env var, so the value must be inlined.
// At runtime, process.env.SENTRY_DSN still wins if set (used by dev:sentry).
const sentryDefine = {
  __SENTRY_DSN__: JSON.stringify(process.env.SENTRY_DSN ?? ''),
  // A local build (scripts/package.mjs --local) turns off the release services
  // — update feed, analytics, crash reports. See src/shared/localBuild.ts.
  __LOCAL_BUILD__: JSON.stringify(process.env.LOCAL_BUILD === '1'),
}

function readBuildDetails() {
  const timestamp = new Date().toISOString()
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: __dirname,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()

  try {
    const commit = git('rev-parse', '--short', 'HEAD')
    const dirty = Boolean(git('status', '--porcelain', '--untracked-files=normal', '--', '.'))
    return { commit, dirty, timestamp }
  } catch {
    return { commit: 'unknown', dirty: false, timestamp }
  }
}

// Keep the last few builds' files so a running dev app can still load code it
// hasn't used yet after a rebuild (see scripts/keepRecentBuilds.mjs).
const emptyOutDir = cleanBuildRequested()

// index.html paints before React loads, so it cannot import the brand registry.
// Inject the product name and the wordmark from brand/ at build (and dev) time.
function brandHtml(): Plugin {
  return {
    name: 'brand-html',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const { name } = JSON.parse(readFileSync(resolve(__dirname, 'resources/brand/brand.json'), 'utf8'))
        const wordmark = readFileSync(resolve(__dirname, 'resources/brand/logo-wordmark.svg'), 'utf8')
          .replace(/<!--[\s\S]*?-->/g, '')
          .trim()
          .split('{{brand.name}}').join(name)
          .replace('<svg', '<svg style="height:56px;color:#6b6762;overflow:visible"')
        return html.replace('{{brand.name}}', name).replace('{{brand.wordmark}}', wordmark)
      },
    },
  }
}

export default defineConfig({
  main: {
    define: { ...sentryDefine, __BUILD_DETAILS__: JSON.stringify(readBuildDetails()) },
    // Externalize node_modules EXCEPT pi packages — they are pure ESM and
    // must be bundled inline so the CJS main process can load them.
    plugins: [externalizeDepsPlugin({ exclude: ['@earendil-works/pi-ai', '@earendil-works/pi-agent-core', '@earendil-works/pi-coding-agent', 'pptx-ts', 'pptx-html'] }), keepRecentBuilds(), { name: 'source-file-helper', buildStart: buildSourceFile }, { name: 'canvas-cursor-helper', buildStart: buildCanvasCursor }, artifactFramePlugin(), extensionKitPlugin(), bundledPackagesPlugin()],
    build: {
      outDir: 'dist/main',
      emptyOutDir,
      sourcemap: process.env.CATE_PROFILE_SOURCEMAPS === '1',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // PPTX Presentations REQ-002: the deck worker, a worker_threads entry beside index.js.
          pptxWorker: resolve(__dirname, 'src/main/pptx/pptxWorker.ts'),
          extensionArchiveWorker: resolve(__dirname, 'src/main/extensions/extensionArchiveWorker.ts'),
          // The parse worker: large connected sources are parsed off the main thread.
          sourceParseWorker: resolve(__dirname, 'src/main/sources/sourceParseWorker.ts'),
          // The write worker: connected xlsx, CSV and Markdown-folder sources are written off the main thread.
          sourceWriteWorker: resolve(__dirname, 'src/main/sources/sourceWriteWorker.ts'),
          // The journal's source-map worker: a window bundle's map is parsed off the main thread (REQ-072 AC5).
          journalSourceMapWorker: resolve(__dirname, 'src/main/journal/journalSourceMapWorker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@earendil-works/pi-ai', '@earendil-works/pi-agent-core', '@earendil-works/pi-coding-agent'] }), bundledPackagesPlugin()],
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // Minimal preload for ordinary browser guests. It reports only the
          // focused password field's position/opaque marker to the host so
          // Cate can render autofill suggestions outside untrusted page DOM.
          browserGuest: resolve(__dirname, 'src/preload/browserGuest.ts'),
          // Second preload injected into extension webview guests (the `cate`
          // reverse-API bridge). Emitted alongside index.js in dist/preload/.
          extensionHost: resolve(__dirname, 'src/preload/extensionHost.ts'),
          // Pinned preload for artifact frames: only the narrow artifactHost
          // channel to its viewer (Artifacts REQ-002).
          artifactFrame: resolve(__dirname, 'src/preload/artifactFrame.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    define: sentryDefine,
    // Optimize the editor worker's imports before first use to avoid a dev reload.
    optimizeDeps: {
      include: [
        'monaco-editor/esm/vs/base/common/worker/simpleWorker.js',
        'monaco-editor/esm/vs/editor/common/services/editorSimpleWorker.js',
        'monaco-editor/esm/vs/editor/common/services/editorWorkerHost.js',
      ],
    },
    // Don't let the dev server watch .cooperate/: it holds the app's own project
    // state and git worktrees (full repo checkouts under .cooperate/worktrees).
    // When developing CoOperate in CoOperate, creating a worktree there would
    // otherwise drop a duplicate index.html/tsconfig.json into the watched tree
    // and force a full HMR reload. Anchored to `${root}/.cooperate` rather than a
    // bare `**/.cooperate/**`: the latter matches against ABSOLUTE paths, so when
    // dev runs FROM INSIDE a worktree (whose own path contains
    // `/.cooperate/worktrees/…`) it would ignore the worktree's entire source tree
    // and break HMR. (Merged with Vite's built-in .git/node_modules ignores.)
    server: {
      watch: {
        ignored: [`${resolve(__dirname, '.cooperate')}/**`],
      },
    },
    build: {
      outDir: resolve(__dirname, 'dist/renderer'),
      emptyOutDir,
      // Emit source maps in production so crash-report stacks point at real
      // source locations instead of opaque bundled offsets like
      // "index-DULzyrhX.js:33061:54".
      sourcemap: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html')
        }
      }
    },
    // bundledPackagesPlugin: the third-party notices' list of what this build holds.
    // licenseHeadersVitePlugin: keeps elkjs's license headers (EPL-2.0 §3.3).
    plugins: [react(), brandHtml(), keepRecentBuilds(), licenseHeadersVitePlugin(), bundledPackagesPlugin()],
    css: {
      postcss: resolve(__dirname, 'postcss.config.js')
    }
  }
})
