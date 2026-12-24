// Downloads the public spreadsheet collections named in REQ-058 criterion 1.2 into the local
// cache (node_modules/.cache/source-corpus, never committed) and writes the pinned manifest the
// stress suite reads (src/main/sources/engines/stress/corpus/spreadsheet/collections.json).
//
//   node scripts/spreadsheet-collections.mjs            download everything the manifest lists
//   node scripts/spreadsheet-collections.mjs --refresh  rebuild the manifest from the pinned commits
//
// Every file is pinned by its commit and its SHA-256. A download that fails is reported and the
// run carries on. SheetJS `test_files` was disabled by GitHub and git.sheetjs.com needs a login,
// so it is not available (recorded in `unavailable`).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = join(root, 'src/main/sources/engines/stress/corpus/spreadsheet/collections.json')
const cache = join(root, 'node_modules/.cache/source-corpus')
const sources = [
  { repo: 'apache/poi', commit: 'f63b77bb7497d950073969f9d418f2270dd87edd', under: 'test-data/spreadsheet/', producer: 'Apache POI test-data/spreadsheet', license: 'Apache-2.0 (apache/poi LICENSE and legal/LICENSE at the pinned commit)' },
  { repo: 'tafia/calamine', commit: '93e2e6b32b87a7b1e80bd036ea63bbe6f1ca90a6', under: 'tests/', producer: 'calamine tests', license: 'MIT (tafia/calamine LICENSE-MIT.md at the pinned commit)' },
  { repo: 'exceljs/exceljs', commit: '5bed18b45e824f409b08456b59b87430ded023ab', under: 'spec/integration/data/', producer: 'ExcelJS spec/integration/data', license: 'MIT (exceljs/exceljs LICENSE at the pinned commit)' },
  { repo: 'qax-os/excelize', commit: '7b8cd8c141bed6acdf4facf41dcb628d6e32d31d', under: 'test/', producer: 'Excelize test', license: 'BSD-3-Clause (qax-os/excelize LICENSE at the pinned commit)' },
]
const unavailable = [{ collection: 'SheetJS/test_files', reason: 'Disabled by GitHub staff; git.sheetjs.com requires a login (checked 2026-11-28).' }]
const headers = process.env.GITHUB_TOKEN ? { authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function download(url, expected) {
  const file = join(cache, expected ?? sha256(url))
  if (expected && existsSync(file)) return file
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (expected && sha256(bytes) !== expected) throw new Error('bytes differ from the pinned digest')
  return { bytes }
}

async function refresh() {
  const entries = []
  for (const source of sources) {
    const response = await fetch(`https://api.github.com/repos/${source.repo}/git/trees/${source.commit}?recursive=1`, { headers })
    if (!response.ok) { console.error(`${source.repo}: listing failed (HTTP ${response.status}), skipped`); continue }
    const tree = await response.json()
    for (const item of tree.tree.filter(i => i.type === 'blob' && i.path.startsWith(source.under) && /\.(xlsx|ods)$/i.test(i.path)).sort((a, b) => a.path.localeCompare(b.path))) {
      const url = `https://raw.githubusercontent.com/${source.repo}/${source.commit}/${item.path}`
      try {
        const result = await download(url)
        const digest = sha256(result.bytes)
        mkdirSync(cache, { recursive: true })
        writeFileSync(join(cache, digest), result.bytes)
        entries.push({ name: source.repo.split('/')[1] + '/' + item.path.slice(source.under.length), producer: source.producer, exercises: ['public collection file, contract guessed from its first list'], license: source.license, remote: { url, sha256: digest }, bytes: result.bytes.length })
      } catch (error) { console.error(`${item.path}: ${error.message}, skipped`) }
    }
  }
  writeFileSync(manifestPath, JSON.stringify({ unavailable, entries }, null, 1) + '\n')
  console.log(`${entries.length} files pinned in the manifest`)
}

async function fetchAll() {
  const { entries } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  mkdirSync(cache, { recursive: true })
  let ok = 0
  for (const entry of entries) {
    try {
      const result = await download(entry.remote.url, entry.remote.sha256)
      if (typeof result !== 'string') writeFileSync(join(cache, entry.remote.sha256), result.bytes)
      ok++
    } catch (error) { console.error(`${entry.name}: ${error.message}, not downloaded`) }
  }
  console.log(`${ok} of ${entries.length} files in the local cache`)
}

if (process.argv.includes('--refresh')) await refresh()
else await fetchAll()
