// =============================================================================
// Keys an agent presses in a terminal (`cate.terminal.press`), for the renderer's
// terminal driver and for main when no window shows the terminal.
// =============================================================================

// Friendly key names (lowercased) → the raw byte sequence a terminal expects.
// Beyond this closed list, generic ctrl-<letter> chords are COMPUTED (ctrl-c →
// \x03) rather than enumerated. The sequences go to whatever runs in the
// terminal: a foreground TUI receives the keys, not the shell.
const PRESS_KEYS: Record<string, string> = {
  enter: '\r',
  return: '\r',
  tab: '\t',
  escape: '\x1b',
  esc: '\x1b',
  backspace: '\x7f',
  space: ' ',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  home: '\x1b[H',
  end: '\x1b[F',
}

/** A key name as the table spells it: lower case, with `_`, `-`, `+` and spaces between
 *  words dropped (`Page_Up` → `pageup`), and a modifier chord written `ctrl-<letter>` whatever
 *  joins it (`CTRL_C`, `Ctrl+C`, `ctrl c`, `control-c` and `^C` are all `ctrl-c`). */
export function normalizeKeyName(raw: string): string {
  const key = raw.trim().toLowerCase()
  const caret = /^\^([a-z])$/.exec(key)
  if (caret) return `ctrl-${caret[1]}`
  const chord = /^(?:ctrl|control)\s*[-+_ ]\s*([a-z])$/.exec(key)
  if (chord) return `ctrl-${chord[1]}`
  const words = key.replace(/[-_+ ]+/g, '')
  return words || key
}

/** The byte sequence for a friendly key name (case-insensitive), or null when
 *  unsupported. `ctrl-<letter>` maps to the control byte (letter's position in
 *  the alphabet: ctrl-a = \x01 ... ctrl-z = \x1a); see `normalizeKeyName` for the
 *  spellings accepted. */
export function sequenceForKey(raw: string): string | null {
  const key = normalizeKeyName(raw)
  const direct = PRESS_KEYS[key]
  if (direct !== undefined) return direct
  const ctrl = /^ctrl-([a-z])$/.exec(key)
  if (ctrl) return String.fromCharCode(ctrl[1].charCodeAt(0) - 96)
  return null
}

/** What `cate.terminal.press` accepts, for its `unsupported-key` refusal (24c REQ-071 AC3). */
export const ACCEPTED_KEY_FORMS: readonly string[] = [
  ...Object.keys(PRESS_KEYS),
  'ctrl-<letter>', 'Ctrl+<letter>', 'CTRL_<letter>', '^<letter>',
]
