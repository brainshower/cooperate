import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { BRAND } from '../shared/brand'
import { CLI_RESOURCES } from '../shared/i18n/cliText'
import agent from '../shared/i18n/locales/en/agent.json'
import chat from '../shared/i18n/locales/en/chat.json'
import panels from '../shared/i18n/locales/en/panels.json'
import externalTools from '../shared/i18n/locales/en/externalTools.json'
import settings from '../shared/i18n/locales/en/settings.json'
import common from '../shared/i18n/locales/en/common.json'
import workspace from '../shared/i18n/locales/en/workspaceConfig.json'
import { GLOBAL_SECTION_IDS,WORKSPACE_SECTION_IDS } from '../renderer/settings/settingsSections'
function leaves(value:unknown):string[]{return typeof value==='string'?[value]:value&&typeof value==='object'?Object.values(value).flatMap(leaves):[]}
test('phase17 T-U-012 retired screen names and migration copy stay out of settings resources',()=>{
  expect(leaves({settings,workspace}).join('\n')).not.toMatch(/App Settings|\bmoved from|requests? (?:used|remaining)/i)
  expect(panels.terminal.notice.instantExit).toContain('Try a different shell in Global Settings → Terminal')
  expect(settings.window.title).toBe('Global Settings')
  expect(common.commandPalette.settings).toBe('Global Settings')
  for(const id of ['agent','providers','fileExplorer','agentHooks','cli','shortcuts']) expect(settings.sections).not.toHaveProperty(id)
})
test('both screen section ids have their own nonempty headings and intros',()=>{
  const key=(id:string)=>({'keyboard-shortcuts':'keyboardShortcuts','terminal-agents':'terminalAgents'}[id]??id)
  for(const [ids,resource] of [[GLOBAL_SECTION_IDS,settings],[WORKSPACE_SECTION_IDS,workspace]] as const) for(const id of ids){
    if (id === 'external-tools') {
      const section = resource === settings ? externalTools.section : externalTools.workspace
      expect(section.title).toBeTruthy()
      expect(section.intro).toBeTruthy()
      continue
    }
    expect(resource.sections[(resource===settings?key(id):id) as keyof typeof resource.sections],id).toBeTruthy()
    expect(resource.intros[(resource===settings?key(id):id) as keyof typeof resource.intros],id).toBeTruthy()
  }
})

test('phase17 master refusals name the visible terminal-agent switch and retain the CLI code',async()=>{
 const {cliText}=await import('../shared/i18n/cliText')
 expect(cliText('app.disabled')).toContain(`Let terminal agents control ${BRAND.name}`)
 expect(cliText('app.disabledError')).toBe(`cli-disabled: enable “Let terminal agents control ${BRAND.name}” in Global Settings → Terminal agents`)
})

test('phase17 T-U-012 retired settings leaves are gone while live service errors and font descriptions remain',()=>{
 for(const key of ['groqReady','groqMissing','removeTitle','removeBody','removeGroqBody','changeSearchKeys'])expect(settings.connections).not.toHaveProperty(key)
 expect(settings.connections).not.toHaveProperty('endpoint.summary')
 expect(settings.ai.skills).not.toHaveProperty('scope')
 expect(settings.ai.skills.sources).not.toHaveProperty('token')
 expect(settings.voice).not.toHaveProperty('turnLog')
 expect(settings.voice).not.toHaveProperty('groqKey')
 expect(settings.voice).not.toHaveProperty('deepgramKey')
 expect(settings.connections.search.apiKey.errors.unavailable).toBeTruthy()
 expect(settings.appearance.editorFontFamily.description).toBeTruthy()
 expect(panels.terminal).not.toHaveProperty('hooksOff')
 expect(workspace).not.toHaveProperty('globalSettings')
})

test('phase17 T-U-012 the old top-level settings groups and the four dead keys are gone', () => {
  for (const group of ['agent', 'notifications', 'updates', 'shortcuts', 'skills', 'search']) {
    expect(settings, group).not.toHaveProperty(group)
  }
  expect(settings.window.openJson).not.toHaveProperty('tooltip')
  expect(settings.window.search).not.toHaveProperty('noSections')
  expect(settings.window.search).not.toHaveProperty('noSettings')
  // agent.hooks.missingTooltip lived under settings' old `agent` group (checked above)
  // and in the agent namespace.
  expect(agent.hooks).not.toHaveProperty('missingTooltip')
})

const LOCALE_DIR = 'src/shared/i18n/locales/en'

/** Every English string, keyed `namespace:path`. */
function englishStrings(): Array<[string, string]> {
  const walk = (value: unknown, trail: string): Array<[string, string]> =>
    typeof value === 'string'
      ? [[trail, value]]
      : value && typeof value === 'object'
        ? Object.entries(value).flatMap(([name, child]) =>
          walk(child, trail.endsWith(':') ? `${trail}${name}` : `${trail}.${name}`))
        : []
  return fs.readdirSync(LOCALE_DIR).filter((file) => file.endsWith('.json')).flatMap((file) =>
    walk(JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, file), 'utf8')),
      `${path.basename(file, '.json')}:`))
}

// The only strings allowed to say "Settings" without "Global" in front, because none of
// them names the whole-app screen:
const BARE_SETTINGS_ALLOWED: Record<string, string> = {
  // The subheading over the settings.json file rows in Advanced: it names the file.
  'settings:advanced.groups.file': 'Settings file',
  // Palette result group containing individual settings from multiple screens.
  'common:commandPalette.settingsHeading': 'Settings',
  // The gear menu in the navigation sidebar. It holds both "Global settings…" and
  // "Workspace Configuration", so it names the group of both screens, not one screen.
  'workspace:sidebar.nav.settingsMenu': 'Settings',
  // The paused flag notice has this short action label in Build Spec C-17.
  'context:flag.openSettings': 'Open settings',
  // The connection card's sleep line for a Linux server: it names that desktop's own Settings
  // app (Settings › Power), not this app's screen (Always-On Server REQ-003 AC2).
  'common:runtimeLock.asleepSettingLinux': 'To keep it awake after {{appName}} is quit there, turn off sleep in Settings › Power on that computer.',
  // The button that opens macOS's own Local Network pane when macOS blocks a connection: it
  // names that pane of System Settings, not this app's screen (Always-On Server Fixes REQ-007).
  'common:runtimeLock.openLocalNetworkSettingsDarwin': 'Open Local Network Settings',
}

/** True when the text names a settings screen as plain "Settings" ("Off in Settings",
 *  "Open settings"). macOS's own app is "System Settings"; settings.json is a file. */
function saysPlainSettings(text: string): boolean {
  // Source setup names the specific settings breadcrumb required by REQ-002.7.
  const rest = text.replace(/\bSettings → External tools\b/g, '').replace(/\b(?:Global|System) Settings\b/gi, '')
  return /\bSettings\b/.test(rest) || /\b(?:open|in|to) settings\b(?!\.json)/i.test(rest)
}

test('phase17 T-U-012 no English string calls the whole-app screen plain "Settings"', () => {
  for (const text of ['Off in Settings', 'Open settings', 'Try a shell in Settings, or…']) {
    expect(saysPlainSettings(text), text).toBe(true)
  }
  for (const text of ['Open System Settings', 'Off in Global Settings', 'Open settings.json']) {
    expect(saysPlainSettings(text), text).toBe(false)
  }
  const offenders = englishStrings()
    .filter(([key, text]) => !(key in BARE_SETTINGS_ALLOWED) && saysPlainSettings(text))
  expect(offenders).toStrictEqual([])
  const all = new Map(englishStrings())
  for (const [key, text] of Object.entries(BARE_SETTINGS_ALLOWED)) {
    expect(all.get(key), key).toBe(text)
  }
  // The three strings the screen rename missed, shown as a notice, a cross-link and a
  // CLI error, now name Global Settings.
  expect(chat.activity.panel.failure.offReason).toBe('Off in Global Settings')
  expect(chat.activity.panel.failure.openSettings).toBe('Open global settings')
  expect(CLI_RESOURCES.app.renameHumanInSettings).toContain('Global Settings → General')
})
