// The bundled cooperate-build-extension skill (Extensions REQ-001 – REQ-003,
// REQ-047, REQ-057.2): every topic the Requirements list is in it, findable by
// heading and key phrase, with the exact wordings the user sees. Read from the
// real files under skills/. Lives under src/ because vitest only collects
// src/** tests.
// NO-TRACE: Action template token substitution is covered by the export brand check.
// Test Plans: extension-sources §4.11.1, extensions §4.1.1, cooperate-rename §4.1.10
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, test } from 'vitest'
import { SHADCN_COMPONENTS } from '../../artifact-frame/modules'
import { DATA_COMMAND_NAMES } from '../../shared/dataCommands'
import { EXTENSION_COMMAND_NAMES } from '../../shared/extensionCommands'
import { ACCESS_SCOPES, FIELD_TYPES, ITEM_ACTIONS } from '../../shared/extensionDeclaration'
import { applyBrandTokens, BRAND } from '../../shared/brand'
import { swappedApplyBrandTokens, SWAPPED_PINNED } from '../../test/brandSwap'

const dir = path.resolve('resources/skills/cooperate-build-extension')
/** The text as written, with brand tokens. */
const readSource = (file: string): string => readFileSync(path.join(dir, file), 'utf8')
/** The text as an agent reads it once seeded: brand tokens filled. */
const read = (file: string): string => applyBrandTokens(readSource(file))
const flat = (text: string): string => text.replace(/\s+/g, ' ')

const skill = read('SKILL.md')
const referenceFiles = readdirSync(path.join(dir, 'references')).filter(file => file.endsWith('.md')).sort()
const references = Object.fromEntries(referenceFiles.map(file => [file, read(`references/${file}`)]))
const everything = [skill, ...Object.values(references)].join('\n')
const everythingSource = [readSource('SKILL.md'), ...referenceFiles.map(file => readSource(`references/${file}`))].join('\n')

const headings = [...skill.matchAll(/^##\s+(.+)$/gm)].map(match => match[1]!.trim())
/** A `##` section of the entry file, on one line. */
const section = (heading: string): string => {
  const part = skill.split(/^## /m).find(candidate => candidate.startsWith(`${heading}\n`))
  expect(part, `section "${heading}"`).toBeDefined()
  return flat(part!)
}
const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
const description = flat(frontmatter.match(/^description: >-\n((?: {2}.*\n?)+)/m)?.[1] ?? '').trim()

/** Every `ask_user` example in the entry file, parsed. */
const askExamples = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map(match => JSON.parse(match[1]!) as { questions?: Array<{ question: string; options?: Array<{ label: string; description?: string; icon?: string; recommended?: boolean }> }> })
const questions = askExamples.flatMap(example => example.questions ?? [])

describe('the cooperate-build-extension skill', () => {
  it('T-U-002 is one entry file with references, and the entry names each of them', () => {
    expect(frontmatter).toMatch(/^name: cooperate-build-extension$/m)
    expect(referenceFiles).toStrictEqual(['building-a-connector.md', 'data.md', 'documents.md', 'manifest.md', 'markdown-folders.md', 'own-program.md', 'panel.md', 'upgrades.md'])
    for (const file of referenceFiles) expect(skill, file).toContain(`references/${file}`)
  })

  // Always-On Server Fixes REQ-019 — Test Plan T-U-23.3.16.
  it('T-U-23.3.16 a program of the extension\'s own: when, its variables by brand token, the answer\'s shape, a helper, one check, and changes from elsewhere', () => {
    const source = readSource('references/own-program.md')
    const guide = flat(references['own-program.md']!)
    // When to use one (AC1).
    expect(guide).toMatch(/## When to use one/)
    expect(guide).toContain('"server": { "command":')
    // The address and token variables, written through brand tokens (AC1, AC4).
    expect(source).toContain('{{brand.pinned.envPrefix}}API')
    expect(source).toContain('{{brand.pinned.envPrefix}}TOKEN')
    expect(guide).toContain(`${BRAND.pinned.envPrefix}API`)
    expect(source).not.toContain(BRAND.pinned.envPrefix)
    // The answer's shape (AC1).
    expect(guide).toContain('`{ "result": … }`')
    expect(guide).toContain('`{ "error": … }`')
    // A ready helper: returns result, throws on error (AC1).
    const helper = source.match(/```js\n([\s\S]*?)```/)?.[1] ?? ''
    expect(helper).toContain('export async function call(method, args = {})')
    expect(helper).toMatch(/if \('error' in answer\) throw/)
    expect(helper).toContain('return result')
    expect(helper).toContain('Authorization: `Bearer ${token}`')
    // Check the API once from the program, not only unit tests (AC2), and the entry file says so.
    expect(guide).toMatch(/## Check the API once before calling it done/)
    expect(guide).toMatch(/one real call whose answer it reads/)
    expect(section('Check before the user sees it')).toContain('references/own-program.md')
    // Changes made elsewhere (AC3).
    expect(guide).toContain(`window.${BRAND.pinned.extensionGlobal}.data.onChange(cb)`)
    expect(guide).toContain(`window.${BRAND.pinned.extensionGlobal}.storage.onChange(cb)`)
    expect(guide).toMatch(/Data saved on one screen must show on the other while both are open/)
    // The skill's rules: no product name, "extension" (AC4).
    expect(source).not.toContain(BRAND.name)
    expect(guide).toMatch(/\bextension\b/)
  })

  it('T-U-125 the panel reference provides the action and Refresh APIs a source-backed panel uses', () => {
    const guide = references['panel.md']!
    expect(skill).toContain('window.' + BRAND.pinned.extensionGlobal + '.actions.call(action, input)')
    expect(guide).toContain("host.actions.call('list-contacts', {})")
    expect(guide).toContain('list.result')
    expect(guide).toContain('showProblem(saved.message)')
    expect(guide).toContain('host.actions.refresh()')
    expect(guide).toContain('host.data.onChange(')
    expect(guide).toContain('change.sources')
  })

  it('T-U-157 for look-alike sheets the connector guide sends the agent to discovery\'s `lookAlike`, `data_sheets` and an `ask_user` choice question', () => {
    const guide = flat(references['building-a-connector.md']!)
    for (const name of ['`lookAlike`', '`latest`', '`data_sheets`', '`ask_user`']) expect(guide, name).toContain(name)
  })

  it('T-U-162 a look-alike sheet added later is switched with `data_switch`, whose inputs data.md lists', () => {
    expect(flat(references['building-a-connector.md']!)).toContain('`data_switch`')
    expect(flat(references['data.md']!)).toMatch(/\| `switch` \| `item`, `source`, `sheet` \|/)
  })

  it('T-U-127 places skill review after the action help and before installation', () => {
    const help = skill.indexOf('**Write the action help**')
    const review = skill.indexOf('### Review extension skills')
    const install = skill.search(/^## .*Install/m)
    expect(help).toBeGreaterThan(-1)
    expect(review).toBeGreaterThan(help)
    expect(install).toBeGreaterThan(review)
  })

  it('T-U-002 has a heading for every step of the loop, in order', () => {
    const loop = [
      'Extension or artifact',
      'Before you build: check what is installed',
      'Questions',
      'The proposal and the sketch',
      'Build',
      'Install',
      'Check before the user sees it',
      'The first item and the reveal',
      'Iterate',
      'Data formats and upgrades',
      'Working with other extensions\' data',
      'Never do these',
      'Starting from an artifact',
      'The reference extension',
    ]
    expect(headings).toStrictEqual(loop)
  })

  it('T-U-002 2.1 checks extension_list first and offers to open or extend what is installed', () => {
    const text = section('Before you build: check what is installed')
    expect(text).toMatch(/Call `extension_list` first/)
    expect(text).toMatch(/don't build another/)
    expect(text).toMatch(/Offer to open it/)
    expect(text).toMatch(/to extend it/)
  })

  it('T-U-002 2.2 asks about behaviour only, in one ask_user call, with a recommended option on each and no fixed count', () => {
    const text = section('Questions')
    expect(text).toMatch(/About behaviour only/)
    expect(text).toMatch(/One `ask_user` call/)
    expect(text).toMatch(/Recommend the best option/)
    expect(text).toMatch(/There is no fixed count/)
    expect(text).toMatch(/Two questions are always asked/)
  })

  it('T-U-002 2.3 hands the sketch to cooperate-artifact and adds the real size (from cooperate-design), realistic content and what it can\'t show', () => {
    const text = section('The proposal and the sketch')
    expect(text).toMatch(/read the `cooperate-artifact` skill for how to make one/)
    expect(text).toMatch(/The panel's real size/)
    expect(text).toContain('Sketch at 320, 600 and 1000 px wide')
    expect(text).toMatch(/Follow `cooperate-design`'s `references\/extensions\.md`/)
    expect(readFileSync(path.resolve('resources/skills/cooperate-design/references/extensions.md'), 'utf8')).toMatch(/600 × 400/)
    expect(text).toMatch(/Realistic sample content for this user/)
    expect(text).toMatch(/never placeholder text/)
    expect(text).toMatch(/Say what the sketch can't show/)
    expect(text).toMatch(/never delete it/)
  })

  it('T-U-002 2.4 builds into the home folder, declares everything, writes the guide and the when to use it, uses the kit', () => {
    const text = section('Build')
    expect(text).toContain('`~/.cooperate/apps/<id>/`')
    for (const phrase of ['kinds of item', 'kinds of record', 'fields', 'links', 'reads', 'changes']) expect(text, phrase).toContain(`**${phrase}**`)
    expect(text).toMatch(/Write the action help/)
    expect(text).toMatch(/Write the \*when to use it\*\*\* \(`whenToUse`\)/)
    expect(text).toMatch(/with the UI kit/)
    expect(text).toMatch(/Follow the reference extension/)
    expect(text).toMatch(/no build step, no `node_modules` and no network/)
    expect(text).toMatch(/reads and saves through `window\.cooperate\.data` only/)
  })

  it('T-U-002 2.5 installs, checks all three widths in both themes with logs against the sketch, then real sample data and the reveal', () => {
    const install = section('Install')
    expect(install).toMatch(/Call `extension_add` with the folder/)
    expect(install).toMatch(/`pending`: a card is in the chat and \*\*the user approves it there\*\*/)
    expect(install).toMatch(/you are told the outcome as a notification/)
    expect(install).toMatch(/Never try to answer the card yourself/)

    const check = section('Check before the user sees it')
    expect(check).toContain('`extension_screenshot` at **320, 600 and 1000 px** in light and dark')
    expect(check).toMatch(/`extension_logs`/)
    expect(check).toMatch(/Compare with the approved sketch/)
    expect(check).toMatch(/Stop after \*\*three\*\* rounds/)

    const first = section('The first item and the reveal')
    expect(first).toMatch(/Make the first item with `data_new`/)
    expect(first).toMatch(/a small amount of realistic sample data written for the user's use case/)
    expect(first).toMatch(/Never placeholder text/)
    expect(first).toMatch(/`data_add`, or one `data_apply`/)
    expect(first).toMatch(/Reveal it with `extension_open`/)
    // In that order.
    expect(headings.indexOf('Install')).toBeLessThan(headings.indexOf('Check before the user sees it'))
    expect(headings.indexOf('Check before the user sees it')).toBeLessThan(headings.indexOf('The first item and the reveal'))
    expect(first.indexOf('data_new')).toBeLessThan(first.indexOf('Reveal it with `extension_open`'))
  })

  it('T-U-002 2.6 iterates by change, check, then extension_reload only after checking', () => {
    const text = section('Iterate')
    expect(text).toMatch(/Only after checking, `extension_reload`/)
    expect(text).toMatch(/Never reload unchecked code/)
    expect(text.indexOf('extension_screenshot')).toBeLessThan(text.indexOf('extension_reload'))
  })

  it('T-U-002 2.7 raises the format version, ships an upgrade from every older format and tests it on a copy', () => {
    const text = section('Data formats and upgrades')
    expect(text).toMatch(/Raise `data\.formatVersion`\*\* by one whenever stored data changes shape/)
    expect(text).toMatch(/Ship an upgrade from every older format/)
    expect(text).toContain('`upgrade(fromVersion, item)`')
    expect(text).toMatch(/Test it on a copy of real data before replacing/)

    const upgrades = flat(references['upgrades.md']!)
    expect(upgrades).toContain('export function upgrade(fromVersion, item)')
    expect(upgrades).toContain('item = { settings, name, description, // records: [{ id, kind, fields, body, attachments }] }')
    expect(upgrades).toMatch(/No imports, no `require`, no filesystem, no network, no timers/)
    expect(upgrades).toMatch(/in the format fromVersion \+ 1/)
    expect(upgrades).toMatch(/ship an upgrade from every older format/)
    expect(upgrades).toMatch(/never run anything against the items themselves/)
  })

  it('T-U-002 2.9 and 2.10 never edit settings.json or registry files, never write item files, never delete or remove', () => {
    const text = section('Never do these')
    expect(text).toMatch(/Never edit `settings\.json`\*\* \(`extensionSideloadPaths`, `enabledExtensions`\) \*\*or any registry file to install an extension/)
    expect(text).toMatch(/Never write item files directly/)
    expect(text).toMatch(/Never delete an item, and never remove an extension/)
    expect(text).toMatch(/say so and tell the user where/)
    expect(text).toMatch(/Never answer an approval/)
  })

  it('T-U-002 points to the reference extension and says where it is once seeded', () => {
    const text = section('The reference extension')
    expect(text).toContain('`reference/`, beside this file')
    expect(text).toContain('`.cooperate/agent/skills/cooperate-build-extension/reference/`')
    for (const file of ['manifest.json', 'main.jsx', 'data.js', 'actions.mjs', 'upgrade.js', 'sample/', 'sample-format-1/']) expect(text, file).toContain(file)
    for (const shape of ['two kinds of item', 'a link within the same item', 'a link into another kind of item', 'a single kind with no records']) expect(text, shape).toContain(shape)
    // Boards 13 – 15 are not specs: the reference is never described as a sticky board.
    expect(text).not.toMatch(/sticky/i)
  })

  it('T-U-002 the references name the real tools, field types, actions, scopes and kit', () => {
    const tools = [...everything.matchAll(/`((?:data|extension)_[a-z]+)`/g)].map(match => match[1]!)
    expect(tools.length).toBeGreaterThan(20)
    for (const tool of new Set(tools)) {
      const [family, command] = tool.split('_') as [string, string]
      expect(family === 'data' ? DATA_COMMAND_NAMES : EXTENSION_COMMAND_NAMES, tool).toContain(command)
    }
    for (const command of ['list', 'add', 'screenshot', 'logs', 'open', 'reload']) expect(skill, command).toContain(`\`extension_${command}\``)
    const manifest = references['manifest.md']!
    for (const type of FIELD_TYPES) expect(manifest, type).toContain(`\`${type}\``)
    for (const action of ITEM_ACTIONS) expect(manifest, action).toContain(`\`${action}\``)
    for (const scope of ACCESS_SCOPES) expect(manifest, scope).toContain(`"${scope}"`)
    const panel = references['panel.md']!
    for (const name of ['react', 'react-dom/client', '@/components/ui/<name>', '@/lib/utils', 'lucide-react', 'recharts', '@/components/markdown', '@/components/mermaid']) expect(panel, name).toContain(`\`${name}\``)
    for (const call of ['cooperate.panel.context()', 'cooperate.panel.ready()', 'cooperate.panel.onContextChange(cb)', 'cooperate.panel.onOpenRecord(cb)', 'cooperate.data.onChange(cb)', 'cooperate.data.attachmentUrl(', 'cooperate.extension.open(', 'cooperate.theme.onChange(cb)', 'cooperate.storage.panel.get(']) expect(panel, call).toContain(call)
    expect(flat(panel)).toMatch(/A refusal is \*\*not thrown\*\*/)
    // Any component a code example imports is one the kit has.
    for (const match of everything.matchAll(/@\/components\/ui\/([a-z-]+)/g)) expect(SHADCN_COMPONENTS as readonly string[], match[1]).toContain(match[1])
  })

  it('T-U-002 says "extension" and "the agent", and never types the product\'s name', () => {
    expect(everythingSource).not.toMatch(/\bPi\b/)
    expect(everythingSource).not.toContain(BRAND.name)
    expect(everythingSource).toContain('{{brand.name}}')
    // "app" only where it quotes how a user asks, and in the home folder's path.
    const apps = [...flat(everythingSource).matchAll(/.{0,40}\bapps?\b.{0,20}/gi)].map(match => match[0])
    for (const use of apps) expect(use, use).toMatch(/an extension or an app|"extension" or "app"|\{\{brand\.pinned\.homeDirName\}\}\/apps\//)
  })

  it('T-U-003 lists manifests, scopes, file layout, server vs frontend and libraries as never asked', () => {
    const text = section('Questions')
    expect(text).toMatch(/Never ask how it is built\./)
    expect(text).toMatch(/never put to the user: manifests, scopes, file layout, server vs frontend, libraries\./)
    // And it never asks them: no example question is about how the extension is built.
    expect(questions.length).toBeGreaterThanOrEqual(4)
    for (const { question } of questions) expect(question, question).not.toMatch(/manifest|scope|file layout|folder structure|server|frontend|librar|framework|React|database/i)
    expect(section('Never do these')).toMatch(/Never ask the user how to build it/)
  })

  it('T-U-003 holds the storage question\'s wording with No recommended, and the icon question', () => {
    const text = section('Questions')
    expect(text).toContain('Is there a particular place you\'d like <items> saved, rather than the workspace\'s own storage?')
    expect(text).toMatch(/Options: \*\*No\*\* \(recommended, "You don't need to manage a folder\."\) and \*\*Yes, let me pick a folder\*\*/)
    const storage = questions.find(({ question }) => /^Is there a particular place you'd like \w+ saved, rather than the workspace's own storage\?$/.test(question))
    expect(storage?.options?.[0]).toMatchObject({ label: 'No', recommended: true })
    expect(text).toMatch(/Which icon\.\*\* Give three or four suggestions from the icon library \(Phosphor\), one recommended/)
    expect(questions.some(({ question }) => question === 'Which icon?')).toBe(true)
    // Every example question recommends exactly one option.
    for (const { question, options } of questions) expect(options?.filter(option => option.recommended), question).toHaveLength(1)
  })

  it('T-U-004 specifies the proposal: a message, artifact_open, then "Ready to build it?" with Build it (recommended) and Change something', () => {
    const text = section('The proposal and the sketch')
    expect(text).toMatch(/Propose in an ordinary message/)
    expect(text).toMatch(/There is no proposal card and no special tool/)
    expect(text).toMatch(/two or three lines: what the extension does, what it keeps and where/)
    expect(text).toMatch(/\*\*`artifact_open`\*\* the sketch/)
    expect(text).toMatch(/Ask through `ask_user`\*\*, exactly/)
    const proposal = questions.find(({ question }) => question === 'Ready to build it?')
    expect(proposal?.options).toStrictEqual([
      { label: 'Build it', recommended: true, description: 'The sketch is what you want' },
      { label: 'Change something', description: 'Say what should be different' },
    ])
    // The review, the message, the link, then the question.
    expect(text.indexOf('Make the sketch')).toBeLessThan(text.indexOf('Review it, then fix it'))
    expect(text.indexOf('Review it, then fix it')).toBeLessThan(text.indexOf('Write the message'))
    expect(text.indexOf('Write the message')).toBeLessThan(text.indexOf('**`artifact_open`**'))
    expect(text.indexOf('**`artifact_open`**')).toBeLessThan(text.indexOf('Ask through `ask_user`'))
    // Change something updates the same sketch in place.
    expect(text).toMatch(/update the \*\*same\*\* sketch artifact in place, review it as in step 2, and show it with `artifact_show`\. Don't make a new artifact/)
  })

  it('T-U-002 T-U-005: 2.11 describes the artifact path: artifact_list, read, data block to records, storage and icon questions, no sketch approval', () => {
    const text = section('Starting from an artifact')
    expect(text).toMatch(/"make this an extension"/)
    expect(text).toMatch(/Find it with `artifact_list`/)
    expect(text).toMatch(/Read its file, and its data block/)
    expect(text).toMatch(/Map the data block to kinds of record and fields/)
    expect(text).toMatch(/Ask at least the storage question and the icon question, in one `ask_user` call/)
    expect(text).toMatch(/Skip the sketch approval/)
    expect(text).toMatch(/don't ask "Ready to build it\?"/)
    expect(text).toMatch(/go to "Build"/)
    expect(text.indexOf('artifact_list')).toBeLessThan(text.indexOf('Map the data block'))
    expect(text.indexOf('Map the data block')).toBeLessThan(text.indexOf('Skip the sketch approval'))
  })

  it('T-U-002 T-U-120: 2.8 states the only-when-the-user-acts rule and to show unavailable sources', () => {
    const text = section('Working with other extensions\' data')
    expect(text).toMatch(/Declare it\./)
    expect(text).toMatch(/Change another extension's data only in direct response to something the user does in the panel/)
    expect(text).toMatch(/Never in the background/)
    expect(text).toMatch(/Never archive or delete another extension's item/)
    expect(text).toMatch(/Show a missing link plainly/)
    expect(text).toMatch(/Show an unavailable source plainly/)
    expect(text).toMatch(/`no-such-extension`/)
    const data = flat(references['data.md']!)
    expect(data).toMatch(/Change another extension's data only when the user does something in the panel/)
    expect(data).toMatch(/Show that part as unavailable/)
    expect(data).toMatch(/Nothing is deleted in a cascade/)
  })

  it('T-U-145 the icon question gives each suggestion an icon, three or four of them, one recommended', () => {
    const text = section('Questions')
    expect(text).toMatch(/Every option carries an `icon`: the Phosphor icon's name in kebab-case, such as `note-pencil`/)
    const icon = questions.find(({ question }) => question === 'Which icon?')!
    expect(icon.options!.length).toBeGreaterThanOrEqual(3)
    expect(icon.options!.length).toBeLessThanOrEqual(4)
    for (const option of icon.options!) expect(option.icon, option.label).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
    expect(new Set(icon.options!.map(option => option.icon)).size).toBe(icon.options!.length)
    expect(icon.options!.filter(option => option.recommended)).toHaveLength(1)
    // Only the icon question carries icons.
    for (const { question, options } of questions) if (question !== 'Which icon?') for (const option of options ?? []) expect(option.icon, question).toBeUndefined()
  })

  it('T-U-159 the description names an extension, an app, a tool or panel to keep using, and keeping track over time', () => {
    expect(description.length).toBeGreaterThan(0)
    expect(description).toMatch(/^Read this whenever the user asks you to build an extension or an app/)
    expect(description).toMatch(/a tool or a panel they will keep using/)
    expect(description).toMatch(/something to keep track of over time/)
    expect(description).toMatch(/make an artifact into an extension/)
    // One-off views are artifacts: the description doesn't claim them.
    expect(description).not.toMatch(/chart|compar|diagram|dashboard|one-off|table/i)
    expect(description).not.toMatch(/\bPi\b/)
  })

  it('T-U-159 holds rules 5.1 – 5.5', () => {
    const text = section('Extension or artifact')
    // 5.1 kept and used again: build.
    expect(text).toMatch(/The request asks for something kept and used again: build an extension\./)
    // 5.2 could be a one-off view: an artifact, with the one-line mention.
    expect(text).toMatch(/The request could be a one-off view: make an artifact\./)
    expect(text).toMatch(/Read the `cooperate-artifact` skill/)
    expect(text).toMatch(/say in one line that it can become an extension/)
    // 5.3 the one question, with its wording.
    expect(text).toMatch(/Only when the request clearly points both ways\*\*, ask one question first, through `ask_user`: "Something you'll keep using and adding to, or a one-off view\?"/)
    // 5.4 saying which.
    expect(text).toMatch(/Say which you are making, in your first reply\*\*: "I'll build this as an extension you can keep using"/)
    // 5.5 switching on correction, both ways.
    expect(text).toMatch(/When the user corrects you, switch\./)
    expect(text).toMatch(/the artifact becomes the sketch/)
    expect(text).toMatch(/stop at the sketch: it stays as an artifact/)
  })

  it('T-U-160 doesn\'t tell the agent to ask the extension-or-artifact question when the request says "app" or "extension"', () => {
    const text = section('Extension or artifact')
    const direct = text.slice(text.indexOf('The request asks for something kept and used again'), text.indexOf('The request could be a one-off view'))
    expect(direct).toMatch(/says "extension" or "app"/)
    expect(direct).toMatch(/go straight into this skill's loop/)
    expect(direct).toMatch(/Don't ask which they want/)
    expect(direct).not.toContain('ask_user')
    // The question is in the skill once, under the both-ways rule only, and is no example to copy.
    const wording = 'Something you\'ll keep using and adding to, or a one-off view?'
    expect(flat(everything).split(wording)).toHaveLength(2)
    expect(text.indexOf(wording)).toBeGreaterThan(text.indexOf('Only when the request clearly points both ways'))
    expect(questions.map(({ question }) => question)).not.toContain(wording)
    // The loop's own steps never ask it either.
    for (const heading of ['Before you build: check what is installed', 'Questions', 'The proposal and the sketch']) expect(section(heading), heading).not.toMatch(/one-off view\?/)
  })
})

// Drag and Drop Requirements REQ-007 and REQ-008 (Drag and Drop Test Plan §4.2.2, §4.2.3).
describe('Drag and Drop: dragging in the cooperate-build-extension skill', () => {
  const DND_KIT = ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']
  const panel = references['panel.md']!
  const partOf = (file: string, heading: string): string => file.split(/^## /m).find(candidate => candidate.startsWith(`${heading}\n`)) ?? ''
  const dragging = partOf(panel, 'Dragging things')
  const text = flat(dragging)
  const artifactDragging = partOf(applyBrandTokens(readFileSync(path.resolve('resources/skills/cooperate-artifact/SKILL.md'), 'utf8')), 'Dragging things')
  /** The rows of a layout table: layout name → the place fields it names. */
  const layoutRows = (part: string): Record<string, string[]> => Object.fromEntries(
    [...part.matchAll(/^\s*\| ([A-Z][^|]+?) \| ([^|]+?) \|$/gm)].filter(match => match[1] !== 'Layout')
      .map(match => [match[1]!, [...match[2]!.matchAll(/`([a-z]+)`/g)].map(field => field[1]!)]))

  it('T-U-010 panel.md has the same five layouts, with the same place fields, as cooperate-artifact', () => {
    expect(dragging).not.toBe('')
    expect(artifactDragging).not.toBe('')
    const here = layoutRows(dragging)
    expect(Object.keys(here)).toStrictEqual(['Free-form area', 'Discrete groups', 'One ordered list', 'Grid of cells', 'Nesting'])
    expect(here).toStrictEqual(layoutRows(artifactDragging))
  })

  it('T-U-010 states the same rule as cooperate-artifact: a record per thing, groups as things, the order rule, a derived display', () => {
    expect(text).toMatch(/Each draggable thing is a record\*\*, under its own id/)
    expect(text).toMatch(/Never keep the things as one list in a single record/)
    expect(text).toMatch(/These field names are examples\. Name the fields to suit what you build/)
    expect(text).toMatch(/Groups the user can add, rename or reorder are things too/)
    expect(text).toMatch(/The display is derived/)
    // The numbers of the order rule are the same in both skills.
    for (const phrase of ['the number halfway between its new neighbours', 'one less than the first', 'one more than the last', 'closer than 0.000001']) {
      expect(text, phrase).toContain(phrase)
      expect(flat(artifactDragging), phrase).toContain(phrase)
    }
  })

  it('T-U-010 declares positions and orders as number, and a group or parent as choice or link, with types the declaration has', () => {
    expect(text).toMatch(/Positions and orders are `number` fields\./)
    expect(text).toMatch(/A group or a parent is a `choice` when the set is fixed, and a `link` to the group's record when the groups are records/)
    for (const type of ['number', 'choice', 'link']) expect(FIELD_TYPES as readonly string[], type).toContain(type)
    // The example declaration is valid JSON once wrapped, and uses those types.
    const example = dragging.match(/```json\n([\s\S]*?)```/)?.[1]
    expect(example).toBeDefined()
    const fields = JSON.parse(`{${example}}`) as Record<string, { type: string; to?: { kind: string; scope: string } }>
    expect(fields.order!.type).toBe('number')
    expect(fields.group).toMatchObject({ type: 'link', to: { kind: 'group', scope: 'same-item' } })
    // No drag-specific field type is invented.
    for (const field of Object.values(fields)) expect(FIELD_TYPES as readonly string[]).toContain(field.type)
  })

  it('T-U-011 "The UI kit" names each dnd-kit package in backticks, and no drag library the kit lacks', () => {
    const kit = partOf(panel, 'The UI kit')
    for (const name of DND_KIT) expect(kit, name).toContain(`\`${name}\``)
    expect(kit.indexOf('`@dnd-kit/core`')).toBeLessThan(kit.indexOf('Anything else (another package'))
    for (const name of ['@dnd-kit/react', '@dnd-kit/accessibility', 'react-dnd', 'react-beautiful-dnd']) expect(everything, name).not.toContain(name)
  })

  it('T-U-011 "Dragging things" points to cooperate-artifact and says how a drop is saved, shown and put back', () => {
    expect([...panel.matchAll(/^## Dragging things$/gm)]).toHaveLength(1)
    expect(text).toMatch(/The `cooperate-artifact` skill's "Dragging things" section says which hook fits which layout/)
    expect(text).toMatch(/Save once, on drop\*\*: one `cooperate\.data\.edit` of the moved record/)
    expect(text).toMatch(/Never save while the thing is being dragged/)
    expect(text).toMatch(/Show the result from `cooperate\.data\.onChange`/)
    expect(text).toMatch(/Put the thing back when the save is refused\./)
    // A refusal resolves; it is not thrown, so a try/catch would never see it.
    expect(text).toMatch(/A refusal is not thrown: the call resolves to `\{ ok: false, code, message \}`/)
    expect(text).not.toMatch(/\bcatch\b/)
  })

  it('T-U-012 "Build" names dnd-kit among the kit libraries, and step 3 of "Starting from an artifact" maps an object keyed by id to records', () => {
    const build = section('Build')
    expect(build).toMatch(/with the UI kit \(`references\/panel\.md`\): React, the shadcn components, Lucide, Recharts, Markdown, Mermaid, dnd-kit and Tailwind/)
    expect(build).toMatch(/read "Dragging things" in `references\/panel\.md` first/)
    const start = section('Starting from an artifact')
    const step3 = start.slice(start.indexOf('3. Map the data block'), start.indexOf('4. Ask only'))
    expect(step3).toMatch(/An object keyed by id becomes a kind of record the same way a list does/)
    expect(step3).toMatch(/its place fields \(`x` and `y`, `group`, `order`\) become the record's fields/)
    // The list rule it extends is still there.
    expect(step3).toMatch(/each list of things becomes a kind of record/)
  })

  it('T-U-013 says to write drag logic as plain functions tested first, and to ask the user to try the dragging', () => {
    expect(section('Build')).toMatch(/Write the move and reorder logic as plain functions and test them first, in a shell, before they go into the panel/)
    const check = section('Check before the user sees it')
    expect(check).toMatch(/A screenshot cannot drag\./)
    expect(check).toMatch(/When you show a draggable extension, ask the user in one line to try the dragging and say what is off/)
    expect(text).toMatch(/Write the move and reorder logic as plain functions and test them first/)
    // The ask is one line of chat: no new question card, and no new step in the loop.
    expect(check.slice(check.indexOf('A screenshot cannot drag'))).not.toContain('ask_user')
    expect(headings).not.toContain('Dragging things')
  })

  it('T-U-013 the new text says "the agent" and "extension", names no product and never "Pi" or the typed product name', () => {
    const added = [dragging, section('Build'), section('Check before the user sees it'), section('Starting from an artifact')].join('\n')
    expect(added).not.toMatch(/\bPi\b/)
    expect(added).not.toContain(BRAND.name)
    expect(added).not.toMatch(/\bapps?\b(?!\/)/i)
    expect(text).toMatch(/a move the agent made/)
    expect(section('Check before the user sees it')).toMatch(/draggable extension/)
    for (const product of [/sticky/i, /Trello/i, /kanban/i]) expect(dragging, String(product)).not.toMatch(product)
  })
})

describe('the cooperate-extension skill\'s development loop (REQ-019.5)', () => {
  const authoring = applyBrandTokens(readFileSync(path.resolve('resources/skills/cooperate-extension/SKILL.md'), 'utf8'))
  const loop = flat(authoring.split(/^## /m).find(part => part.startsWith('Local development loop\n')) ?? '')

  it('T-U-059 it describes extension add, then the check, then extension reload, and says editing files alone changes nothing', () => {
    expect(loop).not.toBe('')
    const order = ['cooperate extension add <folder>', 'cooperate extension screenshot <id>', 'cooperate extension reload <id>'].map(command => loop.indexOf(command))
    expect(order.every(index => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toStrictEqual(order)
    expect(loop).toContain('editing files changes nothing a panel shows')
    expect(loop).toContain('only `extension add` installs')
    for (const command of ['add', 'screenshot', 'logs', 'reload']) expect(EXTENSION_COMMAND_NAMES, command).toContain(command)
  })

  it('T-U-059 approval is on the card in the chat or, from a terminal, under Needs input; a terminal agent is told no card appears', () => {
    expect(loop).toContain('on the card in the chat, or, when you work from a terminal, under Needs input')
    expect(loop).toContain('From a terminal no card appears: `cooperate extension add` answers `pending`')
    expect(loop).toContain('don\'t wait for a card')
    // The one place a card is mentioned says where it is; nothing tells every caller to wait for one.
    expect(loop).not.toContain('on the card that appears')
    expect(loop.match(/\bcard\b/g)).toHaveLength(3)
  })

  it('T-U-059 nothing tells the agent to set or bump the manifest\'s version: the product numbers versions and overwrites the field', () => {
    const text = flat(authoring)
    expect(text).toContain('Don\'t write it. `extension add` numbers versions itself')
    expect(text).toContain('bump `version` in `package.json` only')
    expect(text).toContain('never set or bump it by hand')
    expect(loop).toContain('writes into the folder\'s `manifest.json` itself')
    for (const gone of ['bump `version` in both', 'bump it for every published change', 'installed copies are keyed by it']) expect(text, gone).not.toContain(gone)
    // The example manifest does not carry a version to copy.
    const example = authoring.slice(authoring.indexOf('```json'), authoring.indexOf('```', authoring.indexOf('```json') + 7))
    expect(example).toContain('"id": "acme.example"')
    expect(example).not.toContain('"version"')
    // No line pairs "bump" with the manifest except to say not to.
    for (const line of authoring.split(/\n\n/).map(flat).filter(part => /bump/i.test(part) && part.includes('manifest.json'))) expect(line).toMatch(/never set or bump it by hand/)
  })

  it('T-U-059 nothing in it sends the agent to a control Settings no longer has', () => {
    for (const gone of ['Add local folder', 'rebuild + panel reload', 'Sideload a folder', 'sideloading', 'catalog source', 'served in place', 'Local catalog']) expect(authoring, gone).not.toContain(gone)
  })

  // Testing the panel's logic first, the same way the artifact skill says.
  it('says the panel\'s logic is tested before it goes in, how, and first in the check before the user sees it', () => {
    const build = section('Build')
    expect(build).toMatch(/\*\*Logic is tested before it goes into the panel\*\*, as the `cooperate-artifact` skill's "Logic: plain\s+functions, tested first" says/)
    expect(build).toMatch(/`node:assert` test with the\s+expected values written down first and the edge cases in it/)
    expect(build).toMatch(/Printing results and reading them is not a\s+test/)
    expect(build).toMatch(/When you change one later, run its test again/)
    const check = section('Check before the user sees it')
    // (Sections are read with their lines joined.) The steps, in order, the tests first.
    const steps = ['1. The tests of the panel\'s logic pass', '2. `extension_screenshot`', '3. `extension_logs`', '4. **Compare with the approved sketch**', '5. Fix what is wrong']
    const at = steps.map(step => check.indexOf(step))
    expect(at.every(index => index >= 0), JSON.stringify(at)).toBe(true)
    expect(at).toStrictEqual([...at].sort((a, b) => a - b))
  })
})

describe('the extension skills name the host API global by the registry (Phase 20 REQ-010.4)', () => {
  // Every shipped text and code file of both extension skills, as written.
  const shipped = (skillDir: string): Array<[string, string]> => {
    const root = path.resolve('resources', 'skills', skillDir)
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(md|js|jsx|html)$/.test(entry.name))
      .map(entry => { const file = path.join(entry.parentPath, entry.name); return [path.relative(root, file), readFileSync(file, 'utf8')] as [string, string] })
  }
  const files = [...shipped(`${BRAND.pinned.skillPrefix}extension`), ...shipped(`${BRAND.pinned.skillPrefix}build-extension`)]
  const hostCall = /(?<![\w.$-])cate\.(agent|browser|canvas|data|editor|extension|files|panel|storage|theme|ui|version|workspace)\b/
  // An extension's own program calls the API over HTTP by the method's wire name, which no
  // registry swap changes (`cate.storage.get`; Always-On Server Fixes REQ-019). Those quoted
  // names, in that one reference, are not host calls.
  const wireMethods = (file: string, text: string): string =>
    file === path.join('references', 'own-program.md') ? text.replace(/(['"`])cate\.[a-z]+(?:\.[a-zA-Z]+)+\1/g, '$1<wire method>$1') : text

  it('T-U-20.1.21 under a registry swap, the skills and the reference extension teach the configured global', () => {
    const filled = files.map(([file, text]) => [file, swappedApplyBrandTokens(text)] as const)
    const all = filled.map(([, text]) => text).join('\n')
    const G = SWAPPED_PINNED.extensionGlobal
    for (const call of ['panel.ready()', 'panel.context()', 'data.onChange(', 'storage.', 'theme.get()']) expect(all, call).toContain(`${G}.${call}`)
    expect(all).toContain(`window.${G}`)
    expect(filled.find(([file]) => file === 'reference/main.jsx')![1]).toContain(`const ${G} = window.${G}\n`)
    for (const [file, text] of filled) {
      expect(text, file).not.toMatch(/\bwindow\.cooperate\b/)
      expect(wireMethods(file, text), file).not.toMatch(hostCall)
    }
  })

  it('T-U-20.1.21 as written, no file calls the host API by a literal name', () => {
    for (const [file, text] of files) {
      expect(text, file).not.toMatch(/\bwindow\.cooperate\b/)
      expect(wireMethods(file, text), file).not.toMatch(hostCall)
    }
  })
})


test('T-U-125 the connector guide names the test-rows file the examples run reads', () => {
  expect(references['building-a-connector.md']!).toContain('sources/<source>.test-rows.json')
})

test('fills the action template import from the installed CLI registry', () => {
  const template = swappedApplyBrandTokens(readSource('references/templates/actions.mjs'))

  expect(template).toContain(`import { ActionError } from '${SWAPPED_PINNED.cliCommand}'`)
})
