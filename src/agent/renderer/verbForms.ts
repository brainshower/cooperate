// English verb forms for text the agent or a service writes as a command
// ("Commit and push the notes", "trash_message"). CoOperate ships in English only.

export type StepForm = 'done' | 'live' | 'failed'

const IRREGULAR: Record<string, string> = {
  be: 'was', become: 'became', begin: 'began', bind: 'bound', bring: 'brought', build: 'built', buy: 'bought', catch: 'caught',
  choose: 'chose', cut: 'cut', do: 'did', draw: 'drew', feed: 'fed', find: 'found', forget: 'forgot', freeze: 'froze', get: 'got',
  give: 'gave', go: 'went', have: 'had', hide: 'hid', hit: 'hit', hold: 'held', keep: 'kept', know: 'knew', leave: 'left',
  let: 'let', lose: 'lost', make: 'made', put: 'put', quit: 'quit', read: 'read', rebuild: 'rebuilt', redo: 'redid',
  remake: 'remade', reread: 'reread', rerun: 'reran', reset: 'reset', rewrite: 'rewrote', run: 'ran', say: 'said', see: 'saw',
  seek: 'sought', sell: 'sold', send: 'sent', set: 'set', shut: 'shut', sleep: 'slept', spend: 'spent', spin: 'spun', split: 'split',
  stand: 'stood', sweep: 'swept', take: 'took', teach: 'taught', tell: 'told', think: 'thought', undo: 'undid', understand: 'understood',
  unset: 'unset', upset: 'upset', wind: 'wound', write: 'wrote', overwrite: 'overwrote', withdraw: 'withdrew',
}
// Verbs whose last consonant doubles before -ed and -ing.
const DOUBLED = new Set(['begin', 'chop', 'commit', 'drop', 'grab', 'jog', 'log', 'map', 'nap', 'pin', 'plan', 'quit', 'rerun', 'run',
  'scan', 'ship', 'shut', 'sit', 'skip', 'slim', 'spin', 'step', 'stop', 'strip', 'swap', 'tag', 'trim', 'unpin', 'wrap', 'zip',
  'get', 'set', 'reset', 'unset', 'put', 'cut', 'hit', 'let', 'submit', 'debug', 'admit', 'emit', 'omit', 'permit', 'unzip', 'upset', 'refer', 'prefer', 'rub'])
// Words ending in -ed that are not past tenses.
const NOT_PAST = new Set(['bed', 'breed', 'bleed', 'embed', 'exceed', 'feed', 'heed', 'need', 'proceed', 'seed', 'shed', 'shred', 'speed', 'succeed', 'weed'])

const consonantY = (word: string) => /[^aeiou]y$/.test(word)

function past(word: string): string {
  if (IRREGULAR[word]) return IRREGULAR[word]
  if (DOUBLED.has(word)) return word + word.at(-1) + 'ed'
  if (word.endsWith('e')) return word + 'd'
  if (consonantY(word)) return word.slice(0, -1) + 'ied'
  return word + 'ed'
}

function gerund(word: string): string {
  if (DOUBLED.has(word)) return word + word.at(-1) + 'ing'
  if (word.endsWith('ie')) return word.slice(0, -2) + 'ying'
  if (/[^aeioy]e$/.test(word) && word !== 'be') return word.slice(0, -1) + 'ing'
  return word + 'ing'
}

/** Puts a word in the form, keeping its leading capital. */
function inflect(word: string, form: 'done' | 'live'): string {
  const lower = word.toLowerCase()
  const changed = form === 'done' ? past(lower) : gerund(lower)
  return word[0] !== lower[0] ? changed[0].toUpperCase() + changed.slice(1) : changed
}

export function startsInPast(phrase: string): boolean {
  const first = phrase.split(' ')[0].toLowerCase()
  return (first.endsWith('ed') && !NOT_PAST.has(first)) || Object.values(IRREGULAR).includes(first) && !IRREGULAR[first]
}

/** "Commit and push the notes" → "Committed and pushed the notes" (done) or "Committing and pushing the notes" (live).
 *  Only the leading verb changes, and the verb right after a leading "and". */
export function phraseForm(phrase: string, form: 'done' | 'live'): string {
  const words = phrase.split(' ')
  words[0] = inflect(words[0], form)
  if (words[1]?.toLowerCase() === 'and' && words[2]) words[2] = inflect(words[2], form)
  return words.join(' ')
}

/** The command form with a lower-case start, for "Couldn't …": "Commit the notes" → "commit the notes". */
export function lowerStart(phrase: string): string {
  return /^[A-Z][a-z]/.test(phrase) ? phrase[0].toLowerCase() + phrase.slice(1) : phrase
}
