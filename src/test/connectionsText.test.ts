import { expect, test } from 'vitest'
import settings from '../shared/i18n/locales/en/settings.json'

// A price or currency, a named plan, or a speed claim.
const FORBIDDEN = /[$€£¥]|\b(?:USD|EUR|per month|\/mo|Pro|Max|Plus|Team|fast|fastest|real-time)\b/i

/** Every string the Connections section can show: row text, help lines, summaries and dialogs. */
function connectionsStrings(): [string, string][] {
  const strings: [string, string][] = []
  const walk = (value: unknown, key: string) => {
    if (typeof value === 'string') strings.push([key, value])
    else if (value && typeof value === 'object') {
      for (const [child, nested] of Object.entries(value)) walk(nested, `${key}.${child}`)
    }
  }
  walk(settings.connections, 'connections')
  return strings
}

test('phase17 T-U-033 Connections text has no prices, named plans or speed claims', () => {
  const strings = connectionsStrings()
  // The scan covers the service descriptions and everything around them, including the
  // pay-per-use line, the Anthropic and Groq texts and the confirmation bodies.
  const keys = strings.map(([key]) => key)
  for (const expected of ['payPerUse', 'groqReference', 'Body']) {
    expect(keys.some(key => key.includes(expected)), expected).toBe(true)
  }
  expect(strings.filter(([key]) => /Purpose$|Description$/.test(key)).length)
    .toBeLessThan(strings.length)
  expect(strings.filter(([, text]) => FORBIDDEN.test(text))).toStrictEqual([])
  // The pattern itself catches each kind of claim.
  for (const sample of ['$5', 'Claude Pro', 'ChatGPT Plus', 'the fastest model', 'real-time']) {
    expect(sample, sample).toMatch(FORBIDDEN)
  }
})
