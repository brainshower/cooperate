import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { catalog, changeOnce, resolveSabotage } from './sabotageCatalog.mjs'

const app = resolve('.')
const poc = resolve('src/test/fixtures/connector-reference')

it('T-U-060 rejects ambiguous and obsolete changes and resolves every actual sabotage exactly once', async () => {
  expect(() => changeOnce('aa', { find: 'a', replace: 'b' })).toThrow('found 2')
  expect(() => changeOnce('abc', { find: 'd', replace: 'b' })).toThrow('found 0')
  expect(changeOnce('xyz', { find: 'y', replace: '$&' })).toBe('x$&z')
  const cases = await catalog(poc)
  const misses = JSON.parse(readFileSync(resolve(poc, 'kit/known-misses.json'), 'utf8')).extensions
  const known = []
  for (const example of cases) {
    const { original, changed } = resolveSabotage(app, poc, example)
    expect(changed, example.name).not.toBe(original)
    if (misses[example.extension]?.[example.name]) known.push(example.name)
  }
  expect(cases.filter(s => s.extension)).toHaveLength(52)
  expect(cases.filter(s => !s.extension && s.format !== 'recovery')).toHaveLength(182)
  expect(cases.filter(s => s.format === 'recovery')).toHaveLength(50)
  expect(known).toHaveLength(3)
  expect(known.sort()).toEqual(Object.values(misses).flatMap(reasons => Object.keys(reasons as object)).sort())
})
