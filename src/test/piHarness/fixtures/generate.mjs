// Run with Node >=22.19: node generate.mjs <installed-package-root> <output-dir>
// The package root must contain node_modules with the requested pinned Pi.
import { pathToFileURL } from 'node:url'
import { fileURLToPath, URL } from 'node:url'
import process from 'node:process'
import console from 'node:console'
import { build } from 'esbuild'
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { makeTestTemp } from '../../../../scripts/testTempFolder.mjs'

const [installRoot, outputDir] = process.argv.slice(2).map((p) => path.resolve(p))
if (!installRoot || !outputDir) throw new Error('Provide installed-package-root and output-dir')
const scratch = makeTestTemp('fixture-writer-')
// Set before importing Pi; never load developer credentials or configuration.
process.env.HOME = scratch
process.env.USERPROFILE = scratch
process.env.PI_CODING_AGENT_DIR = scratch
try {
  const packageDir = path.join(installRoot, 'node_modules/@earendil-works/pi-coding-agent')
  const pkg = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'))
  // Use the public ESM entry (Pi intentionally has no CommonJS export).
  const entry = path.resolve(packageDir, pkg.exports['.'].import)
  const { SessionManager, AuthStorage, buildSessionContext } = await import(pathToFileURL(entry).href)
  await mkdir(outputDir, { recursive: true })
  const session = SessionManager.create('/cate-fixture-workspace', scratch)
  session.appendModelChange('faux', 'faux-1')
  session.appendThinkingLevelChange('high')
  session.appendSessionInfo(`Fixture ${pkg.version}`)
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const assistant = (text) => ({ role: 'assistant', content: [{ type: 'text', text }],
    api: 'faux', provider: 'faux', model: 'faux-1', usage, stopReason: 'stop', timestamp: Date.now() })
  session.appendMessage({ role: 'user', content: 'First fixture question', timestamp: Date.now() })
  session.appendMessage(assistant('First fixture answer'))
  const kept = session.appendMessage({ role: 'user', content: 'Second fixture question', timestamp: Date.now() })
  session.appendMessage(assistant('Second fixture answer'))
  session.appendCompaction('The first question was answered.', kept, 200)
  await copyFile(session.getSessionFile(), path.join(outputDir, `session-${pkg.version}.jsonl`))

  if (pkg.version !== '0.85.1') {
    const authPath = path.join(scratch, 'auth.json')
    const auth = AuthStorage.create(authPath)
    for (const provider of ['anthropic', 'openai-codex', 'github-copilot']) {
      auth.set(provider, { type: 'oauth', access: `fixture-${provider}-access`,
        refresh: `fixture-${provider}-refresh`, expires: provider === 'openai-codex' ? 1 : 4102444800000 })
    }
    auth.set('openai', { type: 'api_key', key: 'fixture-openai-key-not-real' })
    await copyFile(authPath, path.join(outputDir, `auth-${pkg.version}.json`))
  }
  if (pkg.version === '0.80.6') {
    const repo = fileURLToPath(new URL('../../../../', import.meta.url))
    const outfile = path.join(scratch, 'model-writer.mjs')
    await build({
      entryPoints: [path.join(repo, 'src/agent/main/customModels.ts')],
      outfile, bundle: true, platform: 'node', format: 'esm',
      plugins: [{ name: 'fixture-electron-boundary', setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
        builder.onResolve({ filter: /\/logger$/ }, () => ({ path: 'logger', namespace: 'fixture' }))
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({
          contents: name === 'electron'
            ? `export const app = { getPath: () => ${JSON.stringify(scratch)} }`
            : 'export default {info() {}, warn() {}, error() {}}',
        }))
      } }],
    })
    const writer = await import(pathToFileURL(outfile).href)
    await writer.saveCustomOpenAIProvider({ id: 'custom-openai', name: 'Fixture endpoint',
      baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-key-not-real', models: ['fixture-model'] })
    await copyFile(writer.sharedModelsPath(), path.join(outputDir, 'models-0.80.6.json'))
  }
  console.log(JSON.stringify({ writer: pkg.version, sessionId: session.getSessionId(),
    contextMessageCount: buildSessionContext(session.getEntries()).messages.length }))
} finally {
  await rm(scratch, { recursive: true, force: true })
}
