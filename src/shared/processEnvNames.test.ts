// Phase 20 CoOperate Rename — REQ-007 (Test Plan §4.1.7).
import { describe, expect, it, vi } from 'vitest'
import { BRAND } from './brand'
import { ENV_NAMES, SSH_ENV_PATTERN } from './processEnvNames'
import { swappedBrandModule } from '../test/brandSwap'

/** Every handed-over name, without its prefix (Spec §6.1.7 criteria 1–2). */
const HANDED_OVER = [
  'API', 'TOKEN', 'TERMINAL_ID', 'CLI_SESSION_ID', 'ACTOR_TOKEN', 'PANEL_ID', 'PLACEMENT_GROUP', 'TOOL_CALL_ID',
  'HOOK_ENDPOINT', 'HOOK_TOKEN',
  'AUTH_TOKEN', 'AUTH_PARENT', 'AUTH_PARENT_TOKEN', 'AUTH_VERSION',
  'EXTENSIONS_ROOT', 'MCP_CONFIG', 'ALLOWED_TOOLS', 'HANDOFF_KIND',
  'VOICE_MAX_OUTPUT_TOKENS', 'VOICE_LAST_GUARDED', 'SKILLS_CHECK_INPUT',
  'SSH_PASSPHRASE', 'SSH_ASKPASS_SCRIPT', 'SSH_ASKPASS_RELAY', 'LOGIN_ENV_RESOLVED',
]

describe('T-U-20.1.14 handed-over env names', () => {
  it('T-U-20.1.14 every name is the registry prefix plus its suffix, and the list is complete', () => {
    expect(Object.keys(ENV_NAMES).sort()).toStrictEqual([...HANDED_OVER].sort())
    for (const [key, name] of Object.entries(ENV_NAMES)) expect(name).toBe(`${BRAND.pinned.envPrefix}${key}`)
    expect(SSH_ENV_PATTERN).toBe(`${BRAND.pinned.envPrefix}SSH_*`)
    expect(new Set(Object.values(ENV_NAMES)).size).toBe(HANDED_OVER.length)
  })

  it('T-U-20.1.14 a swapped prefix renames every name and leaves none with the old prefix', async () => {
    vi.resetModules()
    vi.doMock(import('./brand'), () => swappedBrandModule())
    try {
      const swapped = await import('./processEnvNames')
      expect(Object.values(swapped.ENV_NAMES).sort()).toStrictEqual(HANDED_OVER.map((suffix) => `ZZ_${suffix}`).sort())
      expect(swapped.SSH_ENV_PATTERN).toBe('ZZ_SSH_*')
      expect(JSON.stringify(swapped)).not.toContain('CATE_')
    } finally {
      vi.doUnmock('./brand')
      vi.resetModules()
    }
  })

  it('T-U-20.1.14 developer and test switches are not handed-over names', () => {
    const suffixes = Object.keys(ENV_NAMES)
    for (const devSwitch of [
      /^E2E/, /^PERF/, /^LIVE_/, /^DEV_/, /^FRESH_USERDATA$/, /^CLEAN_BUILD$/, /^I18N_PSEUDO$/,
      /^RUNTIME_(CACHE|DEV|OFFLINE)$/, /^SMOKE_TEST$/, /^PACKAGED_EXECUTABLE$/, /^FAKE_PLATFORM$/,
      /^DISABLE_/, /^SIMULATE_UPDATE$/, /^AGENT_SLEEP_MS$/, /^MAC_SIGN_IDENTITY$/, /^SKILLS_INDEX_URL$/,
    ]) expect(suffixes.filter((suffix) => devSwitch.test(suffix)), String(devSwitch)).toStrictEqual([])
  })
})
