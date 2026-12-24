// The bundled cooperate-artifact skill (Artifacts REQ-014): every topic the
// Requirements list has its own heading, and the guidance never calls the
// agent "Pi". Lives under src/ because vitest only collects src/** tests.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, test } from 'vitest'
import { applyBrandTokens } from '../../shared/brand'
import { SHADCN_COMPONENTS, moduleLoader } from '../../artifact-frame/modules'
import { compileArtifact } from '../../artifact-frame/compile'

const skill = applyBrandTokens(readFileSync(path.resolve('resources/skills/cooperate-artifact/SKILL.md'), 'utf8'))
const design = readFileSync(path.resolve('resources/skills/cooperate-design/references/artifacts.md'), 'utf8')
const sharedDesign = readFileSync(path.resolve('resources/skills/cooperate-design/SKILL.md'), 'utf8')
const components = readFileSync(path.resolve('resources/skills/cooperate-design/references/components.md'), 'utf8')
const headings = [...skill.matchAll(/^##\s+(.+)$/gm)].map(match => match[1].trim())

test('T-U-035 has a heading for each of the nine topics', () => {
  expect(headings).toStrictEqual(expect.arrayContaining([
    'When to make an artifact',
    'How to write one',
    'Data in the artifact',
    'Logic: plain functions, tested first',
    'Naming',
    'Check it before the user sees it',
    'When to open it',
    'Changes the user sends back',
  ]))
})

test('T-U-035 the description, all the agent sees before it reads the skill, names each kind of request an artifact answers', () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
  const description = (frontmatter.match(/^description: >-\n((?: {2}.*\n?)+)/m)?.[1] ?? '').replace(/\s+/g, ' ').trim()
  expect(description.length).toBeGreaterThan(0)
  // By what the user asks for, not by what the agent plans to make: a comparison is the case that was missed.
  expect(description).toMatch(/^Read this whenever the user asks you to compare several options/)
  for (const request of [/compare several options/, /vendors/, /chart numbers/, /a table they will scan/, /dashboard/, /diagram/, /checklist/, /planner/, /calculate/])
    expect(description, String(request)).toMatch(request)
  // The answer it would otherwise give in the chat is named, so it reads the skill first.
  expect(description).toMatch(/before you answer any of these with a table or a list of figures in the chat/)
  // Each case of the skill's own rule is in the description too.
  const rule = (skill.split(/^## /m).find(part => part.startsWith('When to make an artifact')) ?? '').replace(/\s+/g, ' ')
  for (const word of ['chart', 'comparison of several options', 'table the user will scan', 'dashboard', 'diagram', 'calculator', 'planner', 'checklist']) expect(rule, word).toContain(word)
  expect(description).not.toMatch(/\bPi\b/)
})

test('T-U-035 each topic carries its rule', () => {
  const section = (title: string) => skill.split(/^## /m).find(part => part.startsWith(title)) ?? ''
  expect(section('How to write one')).toMatch(/One file/)
  // Every component the frame bundles is named, and none it does not bundle is offered.
  // Each has its own line saying when to use it, and the skill lists nothing the frame lacks.
  const listed = [...components.matchAll(/^ {6}- `([a-z-]+)`: (.+)$/gm)].map(match => ({ name: match[1], when: match[2] }))
  expect(listed.map(item => item.name).sort()).toStrictEqual([...SHADCN_COMPONENTS].sort())
  for (const item of listed) expect(item.when.trim().length, item.name).toBeGreaterThan(8)
  const unavailable = components.match(/Not available: ([^.]+)\./)?.[1] ?? ''
  for (const name of ['combobox', 'drawer', 'form', 'input-otp', 'sidebar', 'sonner', 'native-select']) {
    expect(unavailable, name).toContain(`\`${name}\``)
    expect(SHADCN_COMPONENTS as readonly string[], name).not.toContain(name)
  }
  for (const library of ['`react`', '`recharts`', '`lucide-react`', '`@/components/markdown`', '`@/components/mermaid`', '`artifact`']) expect(section('How to write one')).toContain(library)
  expect(design).toMatch(/Never hard-code colours/)
  expect(design).toMatch(/md:/)
  expect(section('Data in the artifact')).toMatch(/export const data/)
  expect(section('Data in the artifact')).toMatch(/id="artifact-data"/)
  expect(section('Data in the artifact')).toMatch(/never retype/)
  expect(section('Check it before the user sees it')).toMatch(/\*\*three\*\*/)
  expect(section('Check it before the user sees it')).toMatch(/outline/)
  expect(section('When to open it')).toMatch(/on your own/)
  // `open` marks the current file ready every time; the skill and the tool text must say so.
  expect(section('When to open it')).toMatch(/always\s+marks the file as it is now ready/)
  expect(design).toMatch(/WebRTC/)
  expect(section('Changes the user sends back')).toMatch(/artifact_changes/)
  // What `changes` returns (§7.2), and that a send leaves the file alone.
  for (const field of ['`delta`', '`note`', '`baseline`', '`sentAt`']) expect(section('Changes the user sends back')).toContain(field)
  expect(section('Changes the user sends back')).toMatch(/null when the user has sent nothing/)
  expect(section('Changes the user sends back')).toMatch(/`artifact_show` \(or `artifact_open`/)
  expect(sharedDesign).toContain('“the agent”')
})

test('T-U-035 rules out pop-ups the browser draws outside the artifact, and says what to use instead', () => {
  // The rule is the design skill's own, so it covers extension panels too.
  const rule = sharedDesign.split(/^- \*\*/m).find(part => part.startsWith('No pop-ups drawn by the browser')) ?? ''
  for (const control of ['`alert()`', '`confirm()`', '`prompt()`', '`<select>`', '`<datalist>`', '`<input list="…">`', '`<input type="date">`', '`color`', '`file`']) expect(rule).toContain(control)
  expect(rule).toContain('`@/components/ui/select`')
  expect(rule).toMatch(/suggestions while typing/)
  // The bundled answer for each: a Command in a Popover, a Calendar in a Popover, a DropdownMenu.
  for (const part of ['`Popover`', '`Command`', '`CommandItem`', '`Calendar`', '`DropdownMenu`']) expect(rule).toContain(part)
  // A value that is not in the list must still be enterable, as a native datalist allowed.
  expect(rule).toMatch(/not in the list/)
  // An HTML artifact has no components, so its own file says what to build there.
  const artifactRule = design.split(/^- \*\*/m).find(part => part.startsWith('No pop-ups drawn by the browser')) ?? ''
  expect(artifactRule).toMatch(/HTML artifact/)
  expect(artifactRule).toContain('`SKILL.md`')
  // The skill's own example follows its rule.
  expect(skill.slice(skill.indexOf('```jsx'))).not.toMatch(/<select|<datalist|\blist=|type="(date|time|color|file)"/)
})

test('T-U-035 never calls the agent "Pi" and has no delete', () => {
  expect(skill).not.toMatch(/\bPi\b/)
  expect(skill).not.toMatch(/artifact_delete|cooperate artifact delete/)
})

test('T-U-035 the example only imports what the frame provides', () => {
  const example = skill.slice(skill.indexOf('```jsx'))
  const imports = [...example.matchAll(/from "([^"]+)"/g)].map(match => match[1])
  expect(imports.length).toBeGreaterThan(0)
  for (const source of imports) expect(source).toMatch(/^(react|recharts|lucide-react|artifact|@\/components\/ui\/[a-z]+|@\/components\/(markdown|mermaid)|@\/lib\/utils|@dnd-kit\/(core|sortable|modifiers|utilities))$/)
  expect(example).toContain('export default function')
  expect(example).toContain('export const data')
})

// Extensions REQ-003.3 – .4: the offer to step up, and who answers a request for an extension.
const frontmatterDescription = () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
  return (frontmatter.match(/^description: >-\n((?: {2}.*\n?)+)/m)?.[1] ?? '').replace(/\s+/g, ' ').trim()
}

test('T-U-161 offers once, in one line in the chat, on each of the three signs, and not again after a decline', () => {
  expect(headings).toContain('When an artifact should become an extension')
  const offer = (skill.split(/^## /m).find(part => part.startsWith('When an artifact should become an extension')) ?? '').replace(/\s+/g, ' ')
  for (const sign of ['keeps coming back to the same artifact', 'keeps asking you to add data to it', 'asks it to remember or save things']) expect(offer, sign).toContain(sign)
  expect(offer).toMatch(/\*\*once\*\*, in one line in the chat/)
  expect(offer).toMatch(/declines[^.]*don't offer again for that artifact in this chat/)
  expect(offer).toContain('`cooperate-build-extension`')
  // The offer is a line of chat, not a question card.
  expect(offer).toMatch(/Don't use `ask_user`/)
})

test('T-U-161 the description claims no request for an extension or an app and points them to cooperate-build-extension', () => {
  const description = frontmatterDescription()
  expect(description).toMatch(/Not for a request to build an extension or an app: read cooperate-build-extension for those\.$/)
  // The only mentions of an extension or an app are in that pointer.
  const claims = description.replace(/Not for a request to build an extension or an app: read cooperate-build-extension for those\.$/, '')
  expect(claims).not.toMatch(/\bextensions?\b|\bapps?\b/i)
  // The body sends the request the same way, before any artifact is made.
  const rule = (skill.split(/^## /m).find(part => part.startsWith('When to make an artifact')) ?? '').replace(/\s+/g, ' ')
  expect(rule).toMatch(/asks for an extension or an app, don't make an artifact: read the `cooperate-build-extension` skill/)
})

// Drag and Drop Requirements REQ-006 and REQ-007 (Drag and Drop Test Plan §4.2.1, §4.2.2).
describe('Drag and Drop: dragging in the cooperate-artifact skill', () => {
  const DND_KIT = ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']
  const part = (title: string) => skill.split(/^## /m).find(candidate => candidate.startsWith(`${title}\n`)) ?? ''
  const dragging = part('Dragging things')
  const text = dragging.replace(/\s+/g, ' ')
  const examples = [...dragging.matchAll(/```jsx\n([\s\S]*?)```/g)].map(match => match[1]!)
  /** The rows of the layout table: layout name → place fields. */
  const layouts = [...dragging.matchAll(/^\s*\| ([A-Z][^|]+?) \| ([^|]+?) \|$/gm)].filter(match => match[1] !== 'Layout').map(match => ({ layout: match[1]!, fields: match[2]! }))

  it('T-U-006 "How to write one" lists each dnd-kit name with what it is for, and the description mentions dragging', () => {
    const libraries = part('How to write one')
    for (const name of DND_KIT) {
      const line = libraries.match(new RegExp(`^ +- \`${name}\`: (.+)$`, 'm'))
      expect(line, name).not.toBeNull()
      expect(line![1]!.trim().length, name).toBeGreaterThanOrEqual(8)
    }
    // Listed with the other libraries, before the rule that nothing else is available.
    expect(libraries.indexOf('`@dnd-kit/core`')).toBeGreaterThan(libraries.indexOf('`lucide-react`'))
    expect(libraries.indexOf('`@dnd-kit/utilities`')).toBeLessThan(libraries.indexOf('Anything else (D3'))
    expect(frontmatterDescription()).toMatch(/to arrange or reorder things by dragging them/)
    // The agent's skill list cuts a description off at 1024 characters.
    expect(frontmatterDescription().length).toBeLessThanOrEqual(1024)
  })

  it('T-U-006 offers no drag library the frame does not have', () => {
    for (const name of ['@dnd-kit/react', '@dnd-kit/accessibility', 'react-dnd', 'react-beautiful-dnd', 'react-rnd']) {
      expect(skill, name).not.toContain(name)
      expect(moduleLoader(name), name).toBeUndefined()
    }
    for (const name of DND_KIT) expect(moduleLoader(name), name).toBeTypeOf('function')
  })

  it('T-U-007 has a "Dragging things" section after the testing rule, naming the hooks, scrolling and the write on drop', () => {
    expect(headings).toContain('Dragging things')
    expect(headings.indexOf('Dragging things')).toBe(headings.indexOf('Logic: plain functions, tested first') + 1)
    expect(headings.filter(heading => heading === 'Dragging things')).toHaveLength(1)
    for (const name of ['`useDraggable`', '`useDroppable`', '`useSortable`', '`SortableContext`', '`@dnd-kit/modifiers`']) expect(text, name).toContain(name)
    expect(text).toMatch(/A free-form area:\*\* `useDraggable`/)
    expect(text).toMatch(/Groups and lists:\*\* `useDroppable` on each group, and `useSortable` on each thing/)
    expect(text).toMatch(/Snapping and limits:\*\* `@dnd-kit\/modifiers`/)
    expect(text).toMatch(/the area scrolls inside its own container/)
    expect(text).toMatch(/Write the new place once, on drop\./)
    expect(text).toMatch(/Never write to the data block while dragging/)
    // Between groups: what follows the pointer, and where a held thing is shown, are not the data block.
    expect(text).toMatch(/Between groups:\*\*[^]*`DragOverlay`[^]*`useState`/)
    expect(text).toMatch(/`pointerWithin`, falling back to\s+`closestCorners` for the keyboard/)
  })

  it('T-U-007 points to the testing rule with its four cases, says a screenshot cannot drag and to ask the user to try', () => {
    expect(text).toMatch(/write them as plain functions and test them first, as "Logic: plain functions, tested first" says/)
    for (const testCase of ['moving into an empty group', 'moving to the top', 'dropping a thing onto itself', 'renumbering']) expect(text, testCase).toContain(testCase)
    expect(text).toMatch(/A screenshot cannot drag/)
    expect(text).toMatch(/ask the user in one line to try the dragging and say what is off/)
    // The ask is a line of chat, not a question card.
    expect(text).not.toContain('ask_user')
  })

  it('T-U-008 the section has one jsx example, which compiles and requires only frame modules', () => {
    expect(examples).toHaveLength(1)
    const compiled = compileArtifact(examples[0]!)
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    for (const id of compiled.requires) expect(moduleLoader(id), id).toBeTypeOf('function')
    expect(compiled.requires).toStrictEqual(expect.arrayContaining(['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities', 'artifact']))
    const example = examples[0]!
    expect(example).toContain('export default function')
    // Pointer and keyboard, with an explicit activation distance, and one write on drop.
    expect(example).toMatch(/useSensor\(PointerSensor, \{ activationConstraint: \{ distance: 5 \} \}\)/)
    expect(example).toMatch(/useSensor\(KeyboardSensor/)
    expect(example).toContain('onDragEnd={onDragEnd}')
    // One write to the data block, in the drop handler. What is shown while a thing is held over
    // another group is the example's own state, and a cancelled drag drops it.
    expect(example).not.toMatch(/onDragMove/)
    expect(example.match(/setValue\(/g)).toHaveLength(1)
    expect(/function onDragEnd\([^]*?\n {2}\}/.exec(example)![0]).toContain('setValue(')
    expect(/function onDragOver\([^]*?\n {2}\}/.exec(example)![0]).not.toContain('setValue(')
    expect(example).toContain('<DragOverlay>')
    expect(example).toContain('onDragCancel={letGo}')
    expect(example).toMatch(/const \[preview, setPreview\] = useState\(null\)/)
  })

  it('T-U-008 the example keys its things by id, with their place as fields, and no array of things', () => {
    const block = examples[0]!.match(/export const data = (\{[\s\S]*?\n\})\n/)?.[1]
    expect(block).toBeDefined()
    expect(block).not.toMatch(/[[\]]/)
    const data = new Function(`return (${block})`)() as { groups: Record<string, { order: number }>; things: Record<string, { group: string; order: number }> }
    expect(Array.isArray(data.things)).toBe(false)
    expect(Object.keys(data.things).length).toBeGreaterThan(1)
    for (const [id, thing] of Object.entries(data.things)) {
      expect(thing.order).toBeTypeOf('number')
      expect(Object.keys(data.groups), id).toContain(thing.group)
    }
    for (const group of Object.values(data.groups)) expect(group.order).toBeTypeOf('number')
    // The example never reorders an array to store a move.
    expect(examples[0]).not.toContain('arrayMove')
  })

  it('T-U-008 names no product, and never calls the agent "Pi"', () => {
    for (const product of [/sticky board/i, /sticky note/i, /Trello/i, /kanban/i]) expect(skill, String(product)).not.toMatch(product)
    expect(dragging).not.toMatch(/\bPi\b/)
  })

  it('T-U-009 keys each thing by id, never by its position in an array', () => {
    expect(text).toMatch(/Keep each draggable thing under its own id, never as a position in an array\./)
    expect(text).toMatch(/The data block holds an object keyed by id/)
    expect(text).toMatch(/in an array, one move rewrites every thing after it/)
  })

  it('T-U-009 has the five layouts with their place fields, and says the names are examples', () => {
    expect(layouts.map(row => row.layout)).toStrictEqual(['Free-form area', 'Discrete groups', 'One ordered list', 'Grid of cells', 'Nesting'])
    const fields = Object.fromEntries(layouts.map(row => [row.layout, [...row.fields.matchAll(/`([a-z]+)`/g)].map(match => match[1])]))
    expect(fields).toStrictEqual({
      'Free-form area': ['x', 'y'],
      'Discrete groups': ['group', 'order'],
      'One ordered list': ['order'],
      'Grid of cells': ['row', 'column'],
      Nesting: ['parent', 'order'],
    })
    expect(text).toMatch(/A thing's place is stored as fields of the thing\*\*, chosen to fit the layout/)
    expect(text).toMatch(/These field names are examples\. Name the fields to suit what you build/)
  })

  it('T-U-009 groups are things, an order goes between its neighbours, renumbering is rare and the display is derived', () => {
    expect(text).toMatch(/Groups the user can add, rename or reorder are things too\*\*, each with its own id and its own `order`/)
    expect(text).toMatch(/`order` is a number\./)
    expect(text).toMatch(/the number halfway between its new neighbours/)
    expect(text).toMatch(/one less than the first/)
    expect(text).toMatch(/one more than the last/)
    expect(text).toMatch(/Renumber the siblings 1, 2, 3 … only when two neighbours are closer than 0\.000001/)
    expect(text).toMatch(/The display is derived\./)
    expect(text).toMatch(/filtering on the group and sorting on `order`/)
    // Guidance, not a fixed recipe: no field is called required.
    expect(text).not.toMatch(/must be (called|named)/)
  })
})

// Testing the logic first: what a test is, when it runs, and when it runs again.
describe('the cooperate-artifact skill on testing logic', () => {
  const sectionText = (title: string) => skill.split(/^## /m).find(part => part.startsWith(`${title}\n`)) ?? ''
  const logic = sectionText('Logic: plain functions, tested first')
  const steps = sectionText('Check it before the user sees it')

  it('lays out the test as steps, ending with the artifact written from tested functions', () => {
    const order = ['1. Write the functions in a scratch module', '2. Write a test beside it with `node:assert`', '3. Run it with `node` until every assertion passes', '4. Then write the artifact']
    for (const step of order) expect(logic, step).toContain(step)
    const at = order.map(step => logic.indexOf(step))
    expect(at).toStrictEqual([...at].sort((a, b) => a - b))
    expect(logic).toMatch(/pasted in unchanged/)
  })

  it('says what a test is and is not: expected values written first, edge cases, and that printing is not a test', () => {
    expect(logic).toMatch(/Write down the value you expect for each case before\s+you run it/)
    expect(logic).toMatch(/edge cases: nothing at all, one item, a tie/)
    expect(logic).toMatch(/Printing results and reading them is not a test/)
  })

  it('closes the ways round it: simple-looking code, testing afterwards, a later change, and no shell', () => {
    expect(logic).toMatch(/Do this even when the code looks simple/)
    expect(logic).toMatch(/Writing the artifact first and testing\s+afterwards is not the same/)
    expect(logic).toMatch(/When you change one of these functions later[^]*run the test again/)
    expect(logic).toMatch(/no shell[^]*tell the user in one line that the logic is untested/)
  })

  it('makes passing tests the first step of the check, before any screenshot', () => {
    expect(steps).toMatch(/^1\. The tests of the artifact's logic pass/m)
    expect(steps.indexOf('1. The tests')).toBeLessThan(steps.indexOf('artifact_screenshot'))
    expect(steps).toMatch(/If you changed a\s+function since they last ran, run them again first/)
    // The steps are still numbered in order, and the screenshot loop is unchanged.
    expect([...steps.matchAll(/^(\d)\. /gm)].map(match => Number(match[1]))).toStrictEqual([1, 2, 3, 4, 5])
    expect(steps).toMatch(/\*\*three\*\*/)
  })
})
