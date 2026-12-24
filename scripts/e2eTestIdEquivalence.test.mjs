import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { verifyConvertedTestId } from '../e2e/fixtures/test-id-equivalence.ts'

const card = { id: 'card' }
const other = { id: 'other' }

const unwrapHandles = (value) => {
  if (Array.isArray(value)) return value.map(unwrapHandles)
  if (!value || typeof value !== 'object') return value
  if ('element' in value && 'dispose' in value) return value.element
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unwrapHandles(item)]))
}

class Locator {
  constructor(read, calls = []) { this.read = read; this.calls = calls }
  async elementHandles() { return this.read().map((element) => ({ element, dispose: async () => {} })) }
  // Like Playwright, pass element handles through as their elements wherever they sit in the argument.
  evaluateAll(fn, arg) { return fn(this.read(), unwrapHandles(arg)) }
  getByTestId() { return this }
  filter({ hasText }) { return new Locator(() => this.read().filter((item) => item.id === hasText), this.calls) }
  nth(index) { return new Locator(() => this.read().slice(index, index + 1), this.calls) }
  async all() { return this.read().map((_, index) => this.nth(index)) }
  async count() { return this.read().length }
  async click() { this.calls.push('click') }
  async _expect() { this.calls.push('expect'); return { matches: true } }
}

function locators(readCurrent, readLegacy) {
  const calls = []
  const current = new Locator(readCurrent, calls)
  const legacy = new Locator(readLegacy)
  const scope = { getByTestId: () => current, locator: vi.fn(() => legacy) }
  return { current, calls, scope, verify: () => verifyConvertedTestId(scope, 'card', '[data-card]', 'e2e/card.spec.ts:42') }
}

afterEach(() => vi.unstubAllEnvs())

describe('test-ID equivalence at use', () => {
  it('only resolves the new locator outside verification mode', async () => {
    vi.stubEnv('E2E_VERIFY_TESTIDS', '0')
    const { current, scope, verify } = locators(() => [card], () => [other])
    expect(verify()).toBe(current)
    await current.click()
    expect(scope.locator).not.toHaveBeenCalled()
  })

  it('compares identities and counts before each use and reports the conversion location', async () => {
    vi.stubEnv('E2E_VERIFY_TESTIDS', '1')
    let legacy = [card]
    const { calls, verify } = locators(() => [card], () => legacy)
    const locator = verify()
    await locator.click()
    legacy = [other]
    await expect(locator.click()).rejects.toThrow(/card\.spec\.ts:42.*same elements/)
    legacy = []
    await expect(locator.count()).rejects.toThrow(/card\.spec\.ts:42/)
    expect(calls).toStrictEqual(['click'])
  })

  it('verifies chained locators, returned list items and assertion calls', async () => {
    vi.stubEnv('E2E_VERIFY_TESTIDS', '1')
    let legacy = [card, other]
    const { verify } = locators(() => [card, other], () => legacy)
    const locator = verify()
    await expect(locator.filter({ hasText: 'card' })._expect()).resolves.toStrictEqual({ matches: true })
    const [first] = await locator.all()
    legacy = [other, card]
    await expect(first._expect()).rejects.toThrow(/card\.spec\.ts:42/)
  })
})

test('uses the original selector supplied for a nested conversion rather than querying its new ID on the old scope', async () => {
  vi.stubEnv('E2E_VERIFY_TESTIDS', '1')
  const { verify, scope } = locators(() => [card], () => [card])
  const root = verify()
  const oldRoot = scope.locator.mock.results[0].value
  const original = Locator.prototype.getByTestId
  let oldQueries = 0
  try {
    Locator.prototype.getByTestId = function () {
      if (this === oldRoot) oldQueries++
      return original.call(this)
    }
    const child = verifyConvertedTestId(root, 'nested-card', () => new Locator(() => [card]), 'e2e/card.spec.ts:43')
    await child.click()
  } finally {
    Locator.prototype.getByTestId = original
  }
  expect(oldQueries).toBe(0)
})
