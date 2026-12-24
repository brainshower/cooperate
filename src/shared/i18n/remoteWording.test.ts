// Phase 23 sub-phase 1, INV-01 / REQ-003 / REQ-004: the remote-connection
// strings use plain words. None says runtime, daemon, host or locator, and the
// product is named only through {{appName}}.
// Test Plan: remote-connection §4.2.2
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type Tree = { [key: string]: string | Tree }
const locale = (namespace: string): Tree => JSON.parse(readFileSync(join(__dirname, 'locales/en', `${namespace}.json`), 'utf8'))

function flatten(tree: Tree, prefix = ''): Array<[string, string]> {
  return Object.entries(tree).flatMap(([key, value]) => typeof value === 'string'
    ? [[`${prefix}${key}`, value] as [string, string]]
    : flatten(value, `${prefix}${key}.`))
}

/** The remote-connection key families: `namespace:prefix`. Phase A's must exist;
 *  Phase B's are checked once they do. */
const phaseA = ['common:runtimeLock.', 'workspace:runtimeDot.', 'workspace:serverSection.', 'dialogs:workspaceTrust.']
const phaseB = ['panels:terminal.ended', 'panels:terminal.newSession', 'panels:browser.loadError.remote', 'settings:browser.proxy.remoteNote']

function keys(family: string): Array<[string, string]> {
  const [namespace, prefix] = family.split(':')
  let tree: Tree
  try { tree = locale(namespace) } catch { return [] }
  return flatten(tree).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [`${namespace}:${key}`, value])
}

describe('T-U-23.1.09 the remote-connection strings use plain words', () => {
  it('T-U-23.1.09 every Phase A key family exists', () => {
    for (const family of phaseA) expect(keys(family).length, family).toBeGreaterThan(0)
  })

  it('T-U-23.1.09 no key says runtime, daemon, host or locator, or holds a cooperate-runtime:// address', () => {
    const offenders = [...phaseA, ...phaseB].flatMap(keys)
      .filter(([, value]) => /runtime|daemon|\bhosts?\b|locator|cooperate-runtime:/i.test(value))
    expect(offenders).toStrictEqual([])
  })

  it('T-U-23.1.09 the product is named only through {{appName}}', () => {
    const typed = [...phaseA, ...phaseB].flatMap(keys).filter(([, value]) => /co-?operate|\bcate\b/i.test(value))
    expect(typed).toStrictEqual([])
    // The strings that name the product do it with the variable.
    const named = keys('common:runtimeLock.').filter(([key]) => /missing$|incompatible$|updateOn(Server|Computer)$/.test(key))
    expect(named.length).toBeGreaterThan(0)
    for (const [key, value] of named) expect(value, key).toContain('{{appName}}')
  })

  it('T-U-23.1.09 Delete is retired from the card', () => {
    expect(keys('common:runtimeLock.').map(([key]) => key)).not.toStrictEqual(expect.arrayContaining(['common:runtimeLock.delete']))
    expect(keys('common:runtimeLock.').some(([key]) => /delete/i.test(key))).toBe(false)
  })
})
