// Matching, ranking and grouping are independent of the current window and its actions.
type Command = { id: string; title: string; aliases?: string; disabled?: boolean }

export const paletteFamilies = {
  zoom: ['zoomIn','zoomOut','zoomReset','zoomToFit','zoomToSelection','zoomToPointer','fitToContents'],
  arrange: ['tidyUp','fitSection','compact','distribute','autoLayout','smartOrganize'],
  interface: ['interfaceBigger','interfaceSmaller','interfaceReset'],
  windows: ['focusNext','focusPrevious','nextTab','previousTab','releaseToCanvas','closePanel','deleteNode'],
  workspaces: ['newWorkspace','openWorkspace','closeWorkspace','newWorkspaceWindow','nextCanvas','previousCanvas','switchWorkspaceWindow','closeWindow'],
  new: ['newAgent','newBrowser','newEditor','newTerminal','newCanvas','newBoard','newMap'],
  sidebar: ['toggleSidebar','toggleMinimap','toggleFileExplorer','nav-section-changes','nav-section-windows','nav-section-artifacts'],
  ai: ['quickChat','voiceNew','voiceContinue','dictate','showRelated','contextCopy','contextReadout','contextFlag'],
  documents: ['markdownPreview','toggleOutline','saveFile'],
  browser: ['reload','reloadWindow','back','forward','focusUrl'],
  settings: ['settings','workspaceConfiguration','shortcutHelp'],
}

function words(text: string) {
  return text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

// At the first mismatch try skipping one character on either side, replacing
// it or swapping adjacent letters. An exact interior substring is not a typo.
function nearPrefix(word: string, term: string) {
  if (term.length < 5 || word.length < term.length - 1 || word.includes(term)) return false
  let i = 0
  while (i < term.length && term[i] === word[i]) i++
  const tail = term.slice(i + 1)
  return word.startsWith(tail, i) || word.startsWith(term.slice(i), i + 1) ||
    word.startsWith(tail, i + 1) ||
    (term[i] === word[i + 1] && term[i + 1] === word[i] && word.startsWith(term.slice(i + 2), i + 2))
}

function score(command: Command, terms: string[]) {
  const name = words(command.title)
  const aliases = words(command.aliases ?? '')
  let worst = 0
  for (const term of terms) {
    const matches = (word: string) => word.startsWith(term)
    const near = (word: string) => nearPrefix(word, term)
    const rank = name[0]?.startsWith(term) ? 0 : name.some(matches) ? 1 : aliases.some(matches) ? 2
      : near(name[0] ?? '') ? 3 : name.some(near) ? 4 : aliases.some(near) ? 5 : -1
    if (rank < 0) return -1
    worst = Math.max(rank, worst)
  }
  return worst
}

export function matchCommands<T extends Command>(commands: T[], query: string, recent: string[]) {
  const terms = words(query)
  if (query.trim() && !terms.length) return []
  const recency = (id: string) => recent.includes(id) ? recent.indexOf(id) : recent.length
  return commands.map(command => ({ command, rank: score(command, terms) }))
    .filter(match => match.rank >= 0)
    .sort((a,b) => a.rank - b.rank || recency(a.command.id) - recency(b.command.id))
    .map(match => match.command)
}

export function relatedCommands<T extends Command>(available: T[], direct: T[]) {
  const found = new Set(direct.map(command => command.id))
  const byId = new Map(available.map(command => [command.id, command]))
  const ids = new Set<string>()
  for (const family of Object.values(paletteFamilies)) {
    if (!family.some(id => found.has(id))) continue
    for (const id of family) ids.add(id)
    if (family === paletteFamilies.zoom) {
      ids.add('tidyUp')
      ids.add('fitSection')
    }
  }
  return [...ids].flatMap(id => {
    const item = byId.get(id)
    return item && !found.has(id) && !item.disabled ? [item] : []
  })
}

const storageKey = 'cooperate.recentCommands'
export function recentCommands(storage?: Pick<Storage,'getItem'>): string[] {
  try {
    const parsed: unknown = JSON.parse((storage ?? localStorage).getItem(storageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(0,5) : []
  } catch { return [] }
}

export function rememberCommand(id: string, storage?: Pick<Storage,'getItem'|'setItem'>) {
  try {
    const ids = [id, ...recentCommands(storage).filter(previous => previous !== id)].slice(0,5)
    ;(storage ?? localStorage).setItem(storageKey, JSON.stringify(ids))
  } catch { /* Storage can be unavailable. The selected command still runs. */ }
}
