// Test ID equivalence — verifying third-party wrapper conversions
// NO-TRACE: Contributor tooling exercised in agent-document-refresh.spec.ts.
// @vitest-environment jsdom

import type { Page } from 'playwright'
import { expect, test, vi } from 'vitest'
import { verifyConvertedTestId } from './test-id-equivalence'

function pageWithEditor(markup: string) {
  const host = document.createElement('main')
  host.innerHTML = markup

  function locator(scope: ParentNode, selector: string) {
    const matches = () => Array.from(scope.querySelectorAll(selector))
    return {
      count: async () => matches().length,
      locator: (child: string) => locator(scope, `${selector} ${child}`),
      elementHandles: async () => matches().map(element => Object.assign(element, { dispose: async () => {} })),
      evaluateAll: async <Arg, Value>(callback: (elements: Element[], arg: Arg) => Value, arg: Arg) => callback(matches(), arg),
    }
  }

  return {
    locator: (selector: string) => locator(host, selector),
    getByTestId: (id: string) => locator(host, `[data-testid="${id}"]`),
  } as unknown as Page
}

test('accepts a wrapper containing exactly one element matched by the old selector', async () => {
  vi.stubEnv('E2E_VERIFY_TESTIDS', '1')
  const page = pageWithEditor('<div data-testid="editor-source"><section><div class="monaco-editor"></div></section></div>')

  const wrapper = verifyConvertedTestId(page, 'editor-source', '.monaco-editor', 'source editor', { relation: 'contains' })

  await expect(wrapper.count()).resolves.toBe(1)
})

test.each([
  { scenario: 'the old element is outside the wrapper', markup: '<div data-testid="editor-source"></div><div class="monaco-editor"></div>' },
  { scenario: 'there are multiple old matches in the wrapper', markup: '<div data-testid="editor-source"><div class="monaco-editor"></div><div class="monaco-editor"></div></div>' },
  { scenario: 'there is an extra old match outside the wrapper', markup: '<div data-testid="editor-source"><div class="monaco-editor"></div></div><div class="monaco-editor"></div>' },
  { scenario: 'the wrapper is the old element itself', markup: '<div data-testid="editor-source" class="monaco-editor"></div>' },
])('rejects a containment conversion when $scenario', async ({ markup }) => {
  vi.stubEnv('E2E_VERIFY_TESTIDS', '1')
  const page = pageWithEditor(markup)

  const wrapper = verifyConvertedTestId(page, 'editor-source', '.monaco-editor', 'source editor', { relation: 'contains' })

  await expect(wrapper.count()).rejects.toThrow(/must find one wrapper containing the one original element/)
})
