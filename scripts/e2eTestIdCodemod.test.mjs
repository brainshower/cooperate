// Test ID codemod — locator conversion, audit and cleanup
// NO-TRACE: Contributor tooling for E2E selector migration.

import { describe, expect, it, test } from 'vitest'
import { convertTestIds } from './e2e-test-ids.mjs'

const file = 'e2e/board.spec.ts'
const appFile = 'src/renderer/Board.tsx'
const apply = (body, component, options) => convertTestIds(
  new Map([[file, '// Board — Phase 1\n' + body]]),
  new Map([[appFile, component]]),
  options,
)

describe('test-ID conversion', () => {
  it('adds the ID to the exact data attribute owner and preserves the old selector for verification', () => {
    const result = apply("await page.locator('[data-card]').click()", 'export const Board = () => <section><button data-card>Card</button></section>')
    const spec = result.specs.get(file)
    const app = result.app.get(appFile)
    expect(spec).toContain("verifyConvertedTestId(page, 'card', '[data-card]', 'e2e/board.spec.ts:3')")
    expect(app).toContain('<button data-card data-testid="card">')
    const again = convertTestIds(result.specs, result.app)
    expect(again.changed).toBe(0)
    expect(again.app.get(appFile)).toBe(app)
    expect(again.specs.get(file)).toBe(spec)
  })

  it('includes a selected value in the ID and supports a uniquely known compound selector', () => {
    const result = apply(`const active = page.locator('section > button[data-state="active"]')`, 'const Board = () => <section><button data-state="active">Card</button></section>')
    expect(result.specs.get(file)).toContain("verifyConvertedTestId(page, 'state-active'")
    expect(result.app.get(appFile)).toContain('data-state="active" data-testid="state-active"')
  })

  it('merges references onto the existing ID, reports the merge, and can remove verification wrappers later', () => {
    const result = apply("const card = page.locator('[data-card]')", 'const Card = () => <button data-card data-testid="board-card">Card</button>')
    expect(result.merges).toStrictEqual([expect.objectContaining({ id: 'board-card', selector: '[data-card]' })])
    expect(result.app.get(appFile)).toContain('data-testid="board-card"')
    const clean = convertTestIds(result.specs, result.app, { cleanup: true })
    expect(clean.specs.get(file)).toContain("const card = page.getByTestId('board-card')")
    expect(clean.specs.get(file)).not.toContain('verifyConvertedTestId')
    expect(convertTestIds(clean.specs, clean.app, { cleanup: true }).changed).toBe(0)
  })

  it('leaves ambiguous, dynamic and unsupported selectors for manual work', () => {
    const result = apply("const card = page.locator('[data-card]')\nconst dynamic = page.locator(selector)", 'const Board = () => <><button data-card/><span data-card/></>')
    expect(result.changed).toBe(0)
    expect(result.remaining).toStrictEqual([
      expect.objectContaining({ line: 2, message: expect.stringContaining('2 app elements') }),
      expect.objectContaining({ line: 3, message: expect.stringContaining('dynamic') }),
    ])
  })
})

test('converts nested scopes in one pass and removes nested verification calls together', () => {
  const result = apply("await page.locator('[data-board]').locator('[data-card]').click()", 'const Board = () => <section data-board><button data-card /></section>')
  expect(result.changed).toBe(2)
  expect(result.specs.get(file).match(/verifyConvertedTestId\(/g)).toHaveLength(2)
  expect(convertTestIds(result.specs, result.app).changed).toBe(0)
  const cleaned = convertTestIds(result.specs, result.app, { cleanup: true })
  expect(cleaned.specs.get(file)).toContain("page.getByTestId('board').getByTestId('card')")
})

test('reports missing and unused literal test IDs without counting comments or regex lookups', async () => {
  const { auditTestIds } = await import('./e2e-test-ids.mjs')
  const specs = new Map([[file, [
    "// getByTestId('unused')",
    "const visible = page.getByTestId('shown')",
    "const missing = page.getByTestId('missing')",
    'const byPattern = page.getByTestId(/unused/)',
  ].join('\n')]])
  const app = new Map([[appFile, '<><button data-testid="shown" /><button data-testid="unused" /></>']])
  expect(auditTestIds(specs, app)).toStrictEqual({
    missing: [{ file, line: 3, id: 'missing' }],
    unused: [{ file: appFile, id: 'unused' }],
    prefixCollisions: [],
  })
})

test('reports static IDs using a prefix reserved by dynamic app IDs', async () => {
  const { auditTestIds } = await import('./e2e-test-ids.mjs')
  const app = new Map([
    [appFile, '<div data-testid={`canvas-node-${nodeId}`} />'],
    ['src/renderer/Other.tsx', `<>
<p data-testid="canvas-node-empty" />
<p data-testid={visible ? 'canvas-node-active' : undefined} />
<p data-testid="canvas-nodes" />
<p data-testid="canvas-node" />
</>`],
  ])
  expect(auditTestIds(new Map(), app).prefixCollisions).toStrictEqual([
    { prefix: 'canvas-node-', owner: appFile, file: 'src/renderer/Other.tsx', line: 2, id: 'canvas-node-empty' },
    { prefix: 'canvas-node-', owner: appFile, file: 'src/renderer/Other.tsx', line: 3, id: 'canvas-node-active' },
  ])
})

test('skips role locators and converts ARIA selector locators to test IDs', () => {
  const result = apply(
    "await page.getByRole('button', { name: 'Save', exact: true }).click()\nawait page.locator('[aria-label=\"Close\"]').click()",
    '<main><button>Save</button><button aria-label="Close">X</button></main>',
  )
  expect(result.changed).toBe(1)
  expect(result.specs.get(file)).toContain("page.getByRole('button', { name: 'Save', exact: true })")
  expect(result.specs.get(file)).toContain("'[aria-label=\"Close\"]'")
  expect(result.app.get(appFile)).toContain('aria-label="Close" data-testid="close"')
})

test('skips ambiguous role locators without reporting them', () => {
  const result = apply(
    "const a = page.getByRole('button')\nconst b = page.getByRole('button', { disabled: true })",
    '<main><button>Save</button><button>Close</button></main>',
  )
  expect(result.changed).toBe(0)
  expect(result.remaining).toHaveLength(0)
})

test('converts a value-matching data selector built from a safe variable', () => {
  const result = apply(
    'const row = page.locator(`[data-card-id="${id}"]`)',
    'const Row = ({card}) => <button data-card-id={card.id}>Card</button>',
  )
  expect(result.changed).toBe(1)
  expect(result.specs.get(file)).toContain("verifyConvertedTestId(page, 'card-id-' + String(id), `[data-card-id=\"${id}\"]`")
  expect(result.app.get(appFile)).toContain("data-testid={card.id == null ? undefined : 'card-id-' + String(card.id)}")
  expect(convertTestIds(result.specs, result.app).changed).toBe(0)
})

test('adds reviewed test IDs to explicit JSX owners and rejects ambiguous positions', async () => {
  const { applyTestIdTargets } = await import('./e2e-test-ids.mjs')
  const app = new Map([[appFile, 'const Board = () => (\n  <section>\n    <button aria-label={label}>Save</button>\n  </section>\n)']])
  const target = { file: appFile, line: 3, id: 'save-card' }
  const result = applyTestIdTargets(app, [target])
  expect(result.app.get(appFile)).toContain('<button aria-label={label} data-testid="save-card">')
  expect(applyTestIdTargets(result.app, [target]).changed).toBe(0)
  expect(() => applyTestIdTargets(app, [{ ...target, line: 1 }])).toThrow(/0 elements/)
})

test('can guard a reviewed ID on a forwarded button or on the source data attribute value', async () => {
  const { applyTestIdTargets } = await import('./e2e-test-ids.mjs')
  const app = new Map([[appFile, 'const Board = () => <>\n<PanelButton>{label}</PanelButton>\n<p data-message-role={message.role} />\n</>']])
  const result = applyTestIdTargets(app, [
    { file: appFile, line: 2, id: 'archive', condition: 'canArchive' },
    { file: appFile, line: 3, id: 'message-role-assistant', attribute: 'data-message-role', value: 'assistant' },
  ])
  expect(result.app.get(appFile)).toContain("<PanelButton data-testid={canArchive ? 'archive' : undefined}>")
  expect(result.app.get(appFile)).toContain("data-testid={String(message.role) === 'assistant' ? 'message-role-assistant' : undefined}")
})

test('keeps a double-quoted file’s JS convention and leaves JSX attribute quotes intact', () => {
  const result = apply('const card = page.locator("[data-card]")', 'const Card = () => <button data-card title="Card">Card</button>')
  expect(result.specs.get(file)).toContain('verifyConvertedTestId(page, "card", "[data-card]", "e2e/board.spec.ts:3")')
  expect(result.app.get(appFile)).toContain('data-testid="card"')
})

test('skips getBy* methods silently without converting or reporting', () => {
  const result = apply(
    "const btn = page.getByRole('button', { name: 'Save' })\nconst txt = page.getByText('Hello')\nconst lab = page.getByLabel('Name')",
    '<main><button>Save</button><input aria-label="Name" /></main>',
  )
  expect(result.changed).toBe(0)
  expect(result.remaining).toHaveLength(0)
  expect(result.specs.get(file)).toContain("page.getByRole('button', { name: 'Save' })")
  expect(result.specs.get(file)).toContain("page.getByText('Hello')")
  expect(result.specs.get(file)).toContain("page.getByLabel('Name')")
})

test('removes the containment option with the temporary verification wrapper', () => {
  const source = "import { verifyConvertedTestId } from './fixtures/test-id-equivalence'\nawait verifyConvertedTestId(page, 'editor-source', '.monaco-editor', 'source editor', { relation: 'contains' }).count()\n"
  const result = convertTestIds(new Map([[file, source]]), new Map(), { cleanup: true })

  expect(result.specs.get(file)).toBe("await page.getByTestId('editor-source').count()\n")
})
