import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import rules from './eslint-rules/e2e-test-body.mjs'

const linter = new Linter()
const lint = (rule, source) => {
  return linter.verify(source, {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { e2e: { rules } },
    rules: { [`e2e/${rule}`]: 'warn' },
  }, 'e2e/example.spec.ts').map(({ messageId, line }) => ({ messageId, line }))
}
const test = (body, { title = 'shows a card', extra = '' } = {}) =>
  `test('T-E-001 ${title}', ${extra}async () => {\n${body}\n})`

describe('requirement annotations', () => {
  it('requires EARS annotations even in an untraced spec and checks all supplied statements', () => {
    expect(lint('requirement', '// NO-TRACE: issue repro\n' + test('expect(x).toBe(y)'))).toStrictEqual([{ messageId: 'missing', line: 2 }])
    const malformed = "{ annotation: [{ type: 'requirement', description: 'REQ-001: It works.' }] }, "
    expect(lint('requirement', test('', { extra: malformed }))).toStrictEqual([{ messageId: 'template', line: 1 }])
  })

  it('accepts the plain form and a conditional form on an aliased Playwright test', () => {
    const source = `import { test as mapTest } from './fixtures/map-test'
mapTest('T-E-001 shows a card', { annotation: [
  { type: 'requirement', description: 'REQ-001: The canvas shall display the card.' },
  { type: 'requirement', description: 'REQ-002: When the card opens, the canvas shall show its title.' },
] }, async () => {})
mapTest.skip(process.platform !== 'darwin', 'macOS only')`
    expect(lint('requirement', source)).toStrictEqual([])
    expect(lint('requirement', source.replace('REQ-002:', 'garbage:'))).toStrictEqual([{ messageId: 'template', line: 4 }])
  })

  it('reports every static scenario statement with a second shall', () => {
    const source = `const scenarios = [
  { title: 'pan', requirements: [{ type: 'requirement', description: 'REQ-001: The canvas shall paint.' }] },
  { title: 'zoom', requirements: [{ type: 'requirement', description: 'REQ-001: The canvas shall paint and shall zoom.' }] },
]
for (const scenario of scenarios) {
  test(\`T-E-001 \${scenario.title}\`, { annotation: scenario.requirements }, async () => {})
}`
    expect(lint('requirement', source)).toStrictEqual([{ messageId: 'template', line: 3 }])
    expect(lint('requirement', source.replace(' and shall zoom', ''))).toStrictEqual([])
  })

  it('rejects a shall in the trigger as well as the response', () => {
    const extra = `{ annotation: { type: 'requirement', description: 'REQ-001: When the canvas shall settle, the app shall paint.' } }, `
    expect(lint('requirement', test('', { extra }))).toStrictEqual([{ messageId: 'template', line: 1 }])
  })
})

describe('test body smells', () => {
  it.each([
    ['negative-first', "await expect(card).not.toBeVisible()", "await expect(board).toBeVisible()\nawait expect(card).not.toBeVisible()"],
    ['negative-first', "await expect(card).toHaveCount(0)", "await expect(board).toHaveCount(1)\nawait expect(card).toHaveCount(0)"],
    ['swallowed-failure', "try { await act() } catch {}\nexpect(x).toBe(y)", "try { await act() } catch (error) { throw error }\nexpect(x).toBe(y)"],
    ['swallowed-failure', "await act().catch(() => {})", "await act().catch(error => { throw error })"],
    ['assertion-free-body', "await assertInHelper()", "await test.step('sees the card', async () => { await expect(card).toBeVisible() })"],
    ['self-fulfilling-assertion', "await page.evaluate(() => window.__cateE2E.setActivePanel('x'))\nexpect(await page.evaluate(() => window.__cateE2E.getActivePanel())).toBe('x')", "await page.evaluate(() => window.__cateE2E.setActivePanel('x'))\nawait expect(card).toBeVisible()"],
    ['killed-not-quit', "await closeApp(app)\nawait launchApp()\nexpect(x).toBe(y)", "await quitCleanly(app)\nawait launchApp()\nexpect(x).toBe(y)"],
    ['long-journey-without-steps', "await a.click()\nawait b.fill('x')\nawait c.press('Enter')\nawait d.click()\nawait e.click()\nexpect(x).toBe(y)", "await test.step('opens form', async () => { await a.click() })\nawait b.fill('x')\nawait c.press('Enter')\nawait d.click()\nawait e.click()\nexpect(x).toBe(y)"],
  ])('flags %s and clears it after the relevant change', (rule, bad, good) => {
    const title = rule === 'killed-not-quit' ? 'survives a restart' : 'shows a card'
    expect(lint(rule, test(bad, { title }))).toStrictEqual([expect.objectContaining({ messageId: 'smell' })])
    expect(lint(rule, test(good, { title }))).toStrictEqual([])
  })
})
