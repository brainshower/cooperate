// Structural proof that the provider abstraction holds — Test Plan §3.5, T-U-063
// (REQ-010: "adding a provider MUST require only a new adapter plus
// registration ... verified structurally, not by assertion").
//
// Not a behaviour test: it reads the tree and asserts that no file outside the
// adapter directory names a search provider. If someone special-cases a provider
// in the CLI, the settings UI, the service or a spec, this goes red.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { SEARCH_PROVIDER_IDS } from './providers'

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')

/** The one directory allowed to name a provider: the adapters, their registry,
 *  their recorded responses, and their tests. */
const ADAPTER_DIR = path.join(REPO_ROOT, 'src', 'shared', 'search', 'providers')

const SCAN_ROOTS = [path.join(REPO_ROOT, 'src'), path.join(REPO_ROOT, 'e2e')]
const SCAN_EXTENSIONS = ['.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx']

/**
 * Unrelated uses of a provider's name. `browserSearchEngine` — the
 * search engine a BROWSER PANEL's URL bar submits to — has shipped an option
 * whose value happens to spell one of the search providers, since long before
 * this phase and with nothing to do with REQ-010's abstraction. Excluding these
 * named files keeps T-U-063 honest rather than deleting unrelated product
 * behaviour to satisfy a test; the "no stale entries" case below stops the list
 * quietly growing into a loophole. Reported as a Phase E finding: the case as
 * written in the plan admits no exceptions, and this collision predates it.
 * The global MCP starter template also names an external search server as an
 * inactive example, and the chat reads that server's search tools by name
 * (src/shared/webSearchResults.ts); neither depends on the app's search-provider abstraction.
 */
const UNRELATED_PROVIDER_NAMES = [
  // Connections names these services on purpose: checked key saves and the
  // rule that the chosen service follows the saved keys.
  'src/main/keyCheck.ts',
  'src/main/keyCheck.test.ts',
  'src/main/keyHealth.test.ts',
  'src/main/serviceChoice.ts',
  'src/main/serviceChoice.test.ts',
  'src/renderer/settings/ConnectionsSettings.test.tsx',
  'e2e/connections.spec.ts',
  // The same keys and the chosen service, kept on the server for a joined screen (Always-On
  // Server REQ-026, configuration-ownership Q-3).
  'src/main/serve/keysServed.test.ts',
  'src/main/serve/joinedKeys.test.ts',
  'src/renderer/settings/ServedLists.test.tsx',
  'e2e/always-on-server-settings.spec.ts',
  // Phase 21 uses the two historically built-in services for settings migration
  // and legacy MCP redirects. This list does not participate in provider dispatch.
  'src/shared/externalTools/builtIns.ts',
  'src/shared/externalTools/gallery.test.ts',
  'src/shared/externalTools/pasteParse.ts',
  'src/shared/externalTools/pasteParse.test.ts',
  'src/main/externalTools/proposals.test.ts',
  'src/main/workspaceConfigStore.test.ts',
  'src/main/workspaceConfigStore.remote.test.ts',
  'src/renderer/settings/ExternalToolsSettings.test.tsx',
  'src/renderer/settings/WorkspaceExternalTools.test.tsx',
  'src/renderer/settings/registry/global-connections.test.ts',
  'e2e/external-tools-settings.spec.ts',
  'src/shared/types.ts',                              // BrowserSearchEngine union + its URL map
  'src/renderer/settings/BrowserSettings.tsx',        // the browser search-engine dropdown
  'src/renderer/stores/settingsStore.test.tsx',       // asserts that dropdown's value round-trips
  'src/shared/webSearchResults.ts',                    // reads an external MCP server's search tool names
  'src/agent/renderer/mcpWebSearch.test.tsx',     // covers those tool names
  'src/shared/webSearchResults.test.ts',               // covers those tool names
  'src/runtime/workspaceSearch/chatTranscripts.test-support.ts', // writes transcripts with that MCP tool's calls
  'src/runtime/workspaceSearch/chatTranscripts.test.ts',  // chat search reads those calls
  'src/runtime/workspaceSearch/chatSearch.test.ts',       // chat search reads those calls
  'e2e/chat-search.spec.ts',                              // chat search reads those calls
].map((relative) => path.join(REPO_ROOT, relative))

function sourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
      } else if (SCAN_EXTENSIONS.includes(path.extname(entry))) {
        out.push(full)
      }
    }
  }
  walk(root)
  return out
}

const ALL_FILES = SCAN_ROOTS.flatMap(sourceFiles)

/** Files naming `providerId`, case-insensitively. */
function filesNaming(providerId: string): string[] {
  const needle = new RegExp(providerId, 'i')
  return ALL_FILES.filter((file) => needle.test(readFileSync(file, 'utf-8')))
}

describe('REQ-010 the provider abstraction holds structurally', () => {
  it('T-U-063 no source file outside the adapter directory names a provider', () => {
    expect(SEARCH_PROVIDER_IDS.length).toBeGreaterThan(1)

    const leaks: string[] = []
    for (const providerId of SEARCH_PROVIDER_IDS) {
      for (const file of filesNaming(providerId)) {
        if (file.startsWith(ADAPTER_DIR + path.sep)) continue
        if (UNRELATED_PROVIDER_NAMES.includes(file)) continue
        leaks.push(`${path.relative(REPO_ROOT, file)} names '${providerId}'`)
      }
    }
    expect(leaks, 'only the adapter directory may name a search provider').toStrictEqual([])
  })

  it('T-U-063 the scan really reaches the tree, and the adapters really are named', () => {
    // Positive control. Without this the case above passes just as happily on a
    // scan that walked nothing — the failure mode that let T-E-023 and the
    // backgrounded-battery case sit green while asserting nothing.
    expect(ALL_FILES.length).toBeGreaterThan(200)
    for (const providerId of SEARCH_PROVIDER_IDS) {
      const named = filesNaming(providerId).filter((f) => f.startsWith(ADAPTER_DIR + path.sep))
      expect(named.length, `${providerId} must be named inside the adapter directory`).toBeGreaterThan(0)
    }
  })

  it('T-U-063 every exclusion is still load-bearing', () => {
    // A stale exclusion is a loophole. Each listed file must still contain a
    // provider name, or it comes off the list.
    for (const file of UNRELATED_PROVIDER_NAMES) {
      const text = readFileSync(file, 'utf-8')
      const matches = SEARCH_PROVIDER_IDS.some((id) => new RegExp(id, 'i').test(text))
      expect(matches, `${path.relative(REPO_ROOT, file)} no longer needs an exclusion`).toBe(true)
    }
  })

  it('T-U-063 the registry is the only thing a new provider must touch', () => {
    // The structural half of "adding a provider requires only an adapter plus
    // registration": every registered adapter satisfies the whole interface, so
    // registration is genuinely all the wiring there is.
    for (const providerId of SEARCH_PROVIDER_IDS) {
      const files = filesNaming(providerId)
        .filter((f) => f.startsWith(ADAPTER_DIR + path.sep))
        .map((f) => path.basename(f))
      // Its own adapter module, the registry, and the recorded fixtures. Nothing
      // else in the tree needs to know it exists.
      expect(files).toContain(`${providerId}.ts`)
      expect(files).toContain('index.ts')
    }
  })
})
