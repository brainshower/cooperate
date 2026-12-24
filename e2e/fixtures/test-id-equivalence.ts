import { expect, type FrameLocator, type Locator, type Page } from '@playwright/test'

type LocatorScope = Page | Locator | FrameLocator

const selectorBuilders = new Set([
  'and', 'filter', 'first', 'getByAltText', 'getByLabel', 'getByPlaceholder', 'getByRole',
  'getByTestId', 'getByText', 'getByTitle', 'last', 'locator', 'nth', 'or',
])
const frameBuilders = new Set(['contentFrame', 'frameLocator', 'owner'])
const EQUIVALENCE_SETTLE_MS = 600
const locatorPairs = new WeakMap<object, { current: Locator | FrameLocator; previous: Locator | FrameLocator; verify: () => Promise<void> }>()

async function compare(current: Locator, previous: Locator, location: string, insideWrapper?: Locator): Promise<void> {
  await expect.poll(async () => {
    const oldElements = await previous.elementHandles()
    try {
      const result = await current.evaluateAll((newElements, { legacy, contains }) => ({
        equal: contains
          ? newElements.length === 1 && legacy.length === 1 && newElements[0] !== legacy[0] && newElements[0].contains(legacy[0])
          : newElements.length === legacy.length && newElements.every((element, index) => element === legacy[index]),
        newCount: newElements.length,
      }), { legacy: oldElements, contains: Boolean(insideWrapper) })
      const wrapperHasOriginal = !insideWrapper || await insideWrapper.evaluateAll((elements, legacy) =>
        elements.length === 1 && elements[0] === legacy[0], oldElements)
      return { ...result, equal: result.equal && wrapperHasOriginal, oldCount: oldElements.length }
    } finally {
      await Promise.all(oldElements.map((element) => element.dispose()))
    }
  }, { message: `${location}: ${insideWrapper ? "test ID and original selector must find one wrapper containing the one original element" : "test ID and original selector must find the same elements"}`, timeout: EQUIVALENCE_SETTLE_MS })
    .toMatchObject({ equal: true })
}

function compareAtUse<T extends Locator | FrameLocator>(
  current: T,
  previous: T,
  check: () => Promise<void>,
  location: string,
): T {
  const argsFor = (arg: unknown): unknown => {
    if (!arg || typeof arg !== 'object') return arg
    const pair = locatorPairs.get(arg)
    if (pair) return pair.previous
    if ('has' in arg || 'hasNot' in arg) {
      const options = arg as { has?: Locator; hasNot?: Locator }
      return { ...options, has: argsFor(options.has), hasNot: argsFor(options.hasNot) }
    }
    return arg
  }
  const wrap = (next: Locator, old: Locator) => compareAtUse(next, old, async () => {
    await check()
    await compare(next, old, location)
  }, location)
  const proxy = new Proxy(current, {
    get(target, key) {
      const member = Reflect.get(target, key, target)
      if (typeof key !== 'string' || typeof member !== 'function' || key === 'constructor') return member
      if (key === 'toString') return member.bind(target)
      if (selectorBuilders.has(key) || frameBuilders.has(key)) {
        return (...args: unknown[]) => {
          const next = Reflect.apply(member, target, args)
          const counterpart: unknown = Reflect.get(previous, key)
          if (typeof counterpart !== 'function') throw new Error(`${location}: cannot compare locator method ${key}`)
          const old = Reflect.apply(counterpart, previous, args.map(argsFor))
          if (frameBuilders.has(key) && key !== 'owner') return compareAtUse(next, old, check, location)
          return wrap(next as Locator, old as Locator)
        }
      }
      return async (...args: unknown[]) => {
        await check()
        for (const arg of args) {
          if (arg && typeof arg === 'object') await locatorPairs.get(arg)?.verify()
        }
        const result = await Reflect.apply(member, target, args)
        if (key === 'all') {
          // eslint-disable-next-line playwright/no-nth-methods -- Verify Playwright's returned list items in their original order.
          return (result as Locator[]).map((item, index) => wrap(item, (previous as Locator).nth(index)))
        }
        if (key === '_expect' || key === 'waitFor') await check()
        return result
      }
    },
  })
  locatorPairs.set(proxy, { current, previous, verify: check })
  return proxy
}

export function verifyConvertedTestId(
  scope: LocatorScope,
  testId: string | RegExp,
  oldSelector: string | ((scope: LocatorScope) => Locator),
  location: string,
  options?: { relation: 'contains' },
): Locator {
  const pair = locatorPairs.get(scope)
  const current = (pair?.current ?? scope).getByTestId(testId)
  if (process.env.E2E_VERIFY_TESTIDS !== '1') return current
  const oldScope = pair?.previous ?? scope
  const findLegacy = (within: LocatorScope) => typeof oldSelector === 'string' ? within.locator(oldSelector) : oldSelector(within)
  const previous = findLegacy(oldScope)
  const insideWrapper = options?.relation === 'contains' ? findLegacy(current) : undefined
  const check = async () => {
    await pair?.verify()
    await compare(current, previous, location, insideWrapper)
  }
  return compareAtUse(current, previous, check, location)
}
