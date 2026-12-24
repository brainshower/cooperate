import { t } from '../../../shared/i18n'
// =============================================================================
// terminal contributor — terminal → selection (REQ-014). The read goes through
// the terminal registry by panelId (its state module, whose xterm imports are
// type-only, so the panel registry stays loadable outside a browser); a
// terminal's id is its panel id (§7.1).
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { getEntry } from '../../lib/terminal/registryState'
import { defineContributor } from './contributor'

export interface TerminalRead { hasSelection(): boolean; getSelection(): string }

export function contributeTerminal(panelId: string, title: string, terminal: TerminalRead | undefined): ContextContribution {
  const identity: ContextLevel = { kind: 'terminal', id: panelId, label: title || t('context:terminalCapture.terminalLabel') }
  if (!terminal || !terminal.hasSelection()) return { levels: [{ ...identity, detail: { truncated: false } }] }
  const text = terminal.getSelection()
  if (!text) return { levels: [{ ...identity, detail: { truncated: false } }] }
  return { levels: [identity, { kind: 'selection', id: null, label: t('context:terminalCapture.bufferSelection'), detail: { truncated: false, text } }] }
}

export const terminalContributor = defineContributor({
  kind: 'terminal',
  fallbackId: (panel) => panel.id,
  identity: (panel) => ({ kind: 'terminal', id: panel.id, label: panel.title || t('context:terminalCapture.terminalLabel') }),
  deepen: (panel) => contributeTerminal(panel.id, panel.title, getEntry(panel.id)?.terminal),
})
