import type { NetworkBlock } from '../../../shared/types'

// Which wording a clear Local Network block takes (Always-On Server Fixes
// REQ-008; Build Spec §B.4.1): keys naming an operating system's setting end in
// its platform's suffix, and only a platform with keys shows them. Today that is
// macOS only; with no suffix the shipped text shows.

const SUFFIXES: Partial<Record<NetworkBlock['platform'], 'Darwin'>> = { darwin: 'Darwin' }

/** The key suffix for this block's wording, or null: show today's text. */
export function networkBlockSuffix(block: NetworkBlock | undefined | null): 'Darwin' | null {
  return block?.kind === 'local-network-blocked' ? SUFFIXES[block.platform] ?? null : null
}

/** Open the platform's Local Network setting (main does nothing where there is none). */
export function openLocalNetworkSettings(): void {
  void window.electronAPI.runtimeOpenLocalNetworkSettings().catch(() => { /* nothing to open */ })
}
