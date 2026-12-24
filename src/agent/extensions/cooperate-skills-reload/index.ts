import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { BRAND } from '../../../shared/brand'
export default function(pi: ExtensionAPI): void {
  pi.registerCommand(`${BRAND.pinned.addonPrefix}skills-reload`, { description: 'Reload available skills', handler: async (_args, context) => { await context.reload() } })
}
