// Test Plan: pi-agent-panel §4.1.23
import { expect, test } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
test('T-U-053 uses theme tokens rather than the retired await constant', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)])
  for (const path of files('src').filter(path => /\.(ts|tsx)$/.test(path) && path !== 'src/shared/awaitColor.test.ts')) {
    expect(readFileSync(path, 'utf8'), path).not.toMatch(/AWAIT_COLOR|#c08a5a|rgba\(192,138,90/i)
  }
})
