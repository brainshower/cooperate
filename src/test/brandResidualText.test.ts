import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRAND } from '../shared/brand'

// The lint rule covers TypeScript. Shipped text that is not TypeScript must not
// type the product name either: it uses {{brand.name}}, filled when the file is
// seeded or installed. Lowercase pinned identifiers (`cooperate` command, `.cooperate/`,
// skill names) are not the product name and are left alone.
const root = resolve(__dirname, '../..')
const NAME = new RegExp(`(?<![\\w])${BRAND.name}(?![\\w])`)

function files(dir: string): string[] {
  return readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`])
}

describe('shipped text names the product only through the brand registry', () => {
  const shipped = [
    'src/renderer/index.html',
    ...files('resources/skills'),
    ...files('src/agent/profile'),
    ...files('src/agent/extensions').filter((file) => file.endsWith('package.json')),
    ...files('src/shared/i18n/locales'),
  ]

  it('finds the shipped files', () => {
    expect(shipped.length).toBeGreaterThan(20)
  })

  it.each(shipped)('%s', (file) => {
    const offending = readFileSync(resolve(root, file), 'utf8').split('\n')
      .map((text, index) => ({ line: index + 1, text }))
      .filter(({ text }) => NAME.test(text))
    expect(offending).toStrictEqual([])
  })
})
