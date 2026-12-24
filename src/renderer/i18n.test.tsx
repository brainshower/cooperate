// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Trans } from 'react-i18next'
import { describe, expect, it } from 'vitest'
import { BRAND } from '../shared/brand'
import { useT } from './i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function render(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div')
  act(() => createRoot(host).render(node))
  return host
}

describe('renderer i18n', () => {
  it('renders hook strings in English with the product name filled in, no provider needed', () => {
    function Probe() {
      const t = useT()
      return <p>{t('settings:ai.skills.requiredBy')}</p>
    }
    expect(render(<Probe />).textContent).toBe(`Required by ${BRAND.name}`)
  })

  it('renders a sentence with markup as one message and keeps the command literal', () => {
    const host = render(<Trans ns="workspaceConfig" i18nKey="intros.terminal-agents" components={{ code: <code /> }} />)
    expect(host.textContent).toBe(
      "Set up status reporting and the cooperate command for terminal agents. The agent itself doesn't need this; coding agents it starts do.",
    )
    expect(host.querySelector('code')?.textContent).toBe('cooperate')
  })
})
