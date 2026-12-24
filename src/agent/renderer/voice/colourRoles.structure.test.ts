// INV-07 / Build Spec B.4 rule 2: colour roles are exclusive. A source scan:
// each new token may be named only by the components that own its role.
// Test Plan: voice-interface §4.3.10
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const SRC = path.resolve('src')
/** Where the tokens are defined, not used. */
const DEFINITIONS = ['shared/theme.ts', 'shared/themes/base.ts', 'renderer/styles/globals.css']
/** Per-theme values of a token, also definitions: Light Subtle's own voice
 *  colours, for contrast (Toolbar and Sidebar OQ-1). */
const THEME_VALUES = ['shared/themes/lightSubtle.ts']

const ROLES: { name: string; pattern: RegExp; files: string[] }[] = [
  // Finished, in the Voice view only: the chip and dot's display mapping, the
  // Finished row (C-17), and the card, deck edge and history card (C-20, C-22,
  // C-23), which are drawn by voice.css.
  { name: 'status-finished', pattern: /status-finished/, files: [
    'agent/renderer/status/StatusChip.tsx', 'agent/renderer/status/StatusDot.tsx',
    'agent/renderer/voice/voiceStatus.ts', 'agent/renderer/voice/voice.css',
  ] },
  // The kind of recording: the toolbar's Voice button, which replaced the rail
  // icon (Toolbar and Sidebar C-2), the recording card (C-12), and the nav's New
  // voice button while its recording runs (Voice Chats in Nav C-1).
  { name: 'voice-new', pattern: /voice-new\b/, files: [
    'renderer/canvas/toolbar/VoiceToolbarButton.tsx', 'agent/renderer/voice/voice.css', 'renderer/nav/NavSidebar.tsx',
  ] },
  // …and the include chip (C-13), "+ context" (C-14) and the focus bar (C-15).
  // The nav's chat list marks the same conversation with the same bar, and its
  // continue control is the continue key (Voice Chats in Nav Build Spec B.3, B.4).
  { name: 'voice-continue', pattern: /voice-continue\b/, files: [
    'renderer/canvas/toolbar/VoiceToolbarButton.tsx', 'agent/renderer/voice/voice.css', 'renderer/nav/ChatList.tsx',
  ] },
  // Dictation: the pill, the insert tint, the pop-up (C-6, C-7, C-8) and its Keys dot; and the
  // same insert tint sent to a web page, which has no app colours (Voice Models Build Spec C-09).
  { name: 'voice-dictate', pattern: /voice-dictate\b/, files: [
    'renderer/voice/dictation/dictation.css', 'renderer/voice/voiceRuntime.ts',
  ] },
  // The red recording dot: the recording card and the dictation pill, nowhere else.
  { name: 'voice-recording', pattern: /voice-recording\b/, files: [
    'renderer/voice/dictation/dictation.css', 'agent/renderer/voice/voice.css',
  ] },
  // History mode (C-23) is gone (Voice Chats in Nav REQ-011): its two slate
  // tokens stay defined in the themes, and nothing may name them.
  { name: 'surface-history', pattern: /surface-history/, files: [] },
  // The overview sections' tints (C-25): shared by the section shell and made cards;
  // bands and rows in globals.css read them as `--section-hue`.
  { name: 'section-*', pattern: /section-(agents|resources|files)\b/, files: ['agent/renderer/sections/Section.tsx', 'agent/renderer/MadeCard.tsx'] },
]

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) { if (name !== '__tests__' && name !== 'test-support') sources(file, out); continue }
    if (/\.(ts|tsx|css)$/.test(name) && !/\.(test|itest)\.tsx?$/.test(name)) out.push(file)
  }
  return out
}

/** CSS rules as [selector, body]. */
function rules(css: string): [string, string][] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => [match[1].trim(), match[2]])
}

test('T-U-089 each colour role is named only by the components INV-07 allows', () => {
  const files = sources(SRC).map(file => ({ name: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }))
  expect(files.length).toBeGreaterThan(500)
  for (const role of ROLES) {
    const users = files.filter(file => !DEFINITIONS.includes(file.name) && !THEME_VALUES.includes(file.name) && role.pattern.test(file.text)).map(file => file.name).sort()
    expect(users, role.name).toStrictEqual([...role.files].sort())
  }
  // The definitions themselves are where the scan says they are.
  for (const name of DEFINITIONS) expect(files.find(file => file.name === name)?.text, name).toMatch(/status-finished/)
})

test('T-U-089 inside the Voice view, each token colours only its own component', () => {
  const owners: [RegExp, RegExp][] = [
    // token → the selectors that may use it
    [/--status-finished/, /^\.voice-(finished|(card|deck-edge)\[data-status="finished"\]$)/],
    [/--voice-recording/, /^\.voice-recdot$/],
    [/--voice-new/, /^\.voice-reccard$/],
    [/--voice-continue/, /^\.voice-(header|reccard\[data-voice-mode="continue"\]|include(:hover|\[data-included="true"\]( \.voice-include-box)?)?|context-marker)$/],
    // The card draws in whichever mode colour it was given.
    [/--voice-mode/, /^\.voice-reccard(-mode)?(\[data-voice-mode="continue"\])?$/],
  ]
  const css = readFileSync(path.join(SRC, 'agent/renderer/voice/voice.css'), 'utf8')
  const found = new Map<string, number>()
  for (const [selector, body] of rules(css)) {
    for (const [token, allowed] of owners) {
      if (!token.test(body)) continue
      found.set(token.source, (found.get(token.source) ?? 0) + 1)
      for (const part of selector.split(',').map(item => item.trim())) expect(part, `${token.source} in "${selector}"`).toMatch(allowed)
    }
  }
  for (const [token] of owners) expect(found.get(token.source) ?? 0, token.source).toBeGreaterThan(0)
  // No status colour is a mode colour's neighbour: strips, chips and rows never
  // take a voice-* token, and the recording card never takes a status token.
  for (const [selector, body] of rules(css)) {
    if (/^\.voice-(strip|finished|skipped|setup|row-|button|stack|deck|history|typed)/.test(selector)) expect(body, selector).not.toMatch(/--voice-(new|continue|dictate|recording|mode)/)
    if (/^\.voice-(reccard|recdot|bars|include|context-marker)/.test(selector)) expect(body, selector).not.toMatch(/--status-/)
    // A card is coloured by its status; the one mode colour on it is the
    // focus bar of the watched conversation's card.
    if (/^\.voice-card/.test(selector) && !/\[data-watched="true"\]/.test(selector)) expect(body, selector).not.toMatch(/--voice-(new|continue|dictate|recording|mode)/)
    // No card, edge, stack or history rule draws a left bar by a border (B.4 rule 3).
    if (/^\.voice-(card|deck|stack|history)/.test(selector)) expect(body, selector).not.toMatch(/border-left/)
  }
  // The Skipped line is neutral: no status colour at all (REQ-029 c4).
  for (const [selector, body] of rules(css)) if (/^\.voice-skipped/.test(selector)) expect(body, selector).not.toMatch(/--status-|--voice-|--activity-/)
})

test('T-U-089 the recording dot is drawn only in the recording card and the dictation pill', () => {
  const files = sources(SRC).map(file => ({ name: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }))
  const dots = files.filter(file => /data-recording-dot|voice-recdot|dictation-dot/.test(file.text)).map(file => file.name).sort()
  expect(dots).toStrictEqual([
    'agent/renderer/voice/RecordingCard.tsx', 'agent/renderer/voice/voice.css',
    'renderer/voice/dictation/DictationPill.tsx', 'renderer/voice/dictation/dictation.css',
  ])
  // Sky blue is never a button or a link.
  const css = readFileSync(path.join(SRC, 'agent/renderer/voice/voice.css'), 'utf8')
  for (const [selector, body] of rules(css)) if (/button|kbd/.test(selector)) expect(body, selector).not.toMatch(/status-finished/)
})
