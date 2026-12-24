import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { KEY_CHECKS } from '../main/keyCheck'

const files = (root: string): string[] =>
  fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) return files(full)
    return /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.') ? [full] : []
  })
const rendererFiles = () => [...files('src/renderer'), ...files('src/agent/renderer')]

test('phase17 T-U-043 key validation stays in main, with no company API hosts or keyCheck import in renderer code',()=>{
  for(const file of rendererFiles()){
    const source=fs.readFileSync(file,'utf8')
    expect(source,file).not.toMatch(/(?:from\s*|import\s*\()['"][^'"]*main\/keyCheck['"]/)
    for(const build of Object.values(KEY_CHECKS)) expect(source,file).not.toContain(new URL(build('canary').url).hostname)
  }
})

test('phase17 T-U-043 renderer code builds no company credential header, so keys leave only through the save bindings',
  () => {
    // The header names a key travels in, taken from the check table itself.
    const credentialHeaders = new Set<string>()
    for (const build of Object.values(KEY_CHECKS)) {
      for (const [name, value] of Object.entries(build('header-canary').headers ?? {})) {
        if (value.includes('header-canary')) credentialHeaders.add(name.toLowerCase())
      }
    }
    expect([...credentialHeaders].sort())
      .toStrictEqual(['authorization', 'x-api-key', 'x-goog-api-key', 'x-subscription-token'])
    const escape = (text: string) => text.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
    const patterns = [...credentialHeaders].map(name =>
      new RegExp(`(['"\`])${escape(name)}\\1|\\b${escape(name)}\\s*:`, 'i'))
    const scanned = rendererFiles()
    expect(scanned.length).toBeGreaterThan(100)
    for (const file of scanned) {
      const source = fs.readFileSync(file, 'utf8')
      for (const pattern of patterns) expect(source, `${file} ${pattern}`).not.toMatch(pattern)
    }
    // The save bindings are the renderer's only way to hand main a key.
    const preload = fs.readFileSync('src/preload/index.ts', 'utf8')
    for (const channel of ['AUTH_SAVE_API_KEY', 'VOICE_KEY_SET', 'SEARCH_KEY_SET', 'SKILLS_SET_TOKEN']) {
      expect(preload, channel).toMatch(new RegExp(`makeInvoker<[^>]+>\\(${channel}\\)`))
    }
  })
