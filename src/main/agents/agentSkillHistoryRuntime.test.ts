import { beforeEach, expect, vi, test } from 'vitest'
import { createAgentHistory, type AgentHistory } from './agentHistory'
const fixture = vi.hoisted(() => ({ text: '', fail: false, given: 0, reads: 0, history: undefined as unknown }))
vi.mock('../../agent/main/sessionTail', async () => ({
  ...await vi.importActual<object>('../../agent/main/sessionTail'),
  sessionRange: () => async (offset: number, length: number) => {
    if (fixture.fail) throw new Error('Runtime unavailable')
    const bytes = Buffer.from(fixture.text), data = bytes.subarray(offset, offset + length)
    if (data.length) { fixture.reads++; fixture.given += data.length }
    return { data, size: bytes.length }
  },
}))
vi.mock('../../agent/main/sessionFiles', () => ({ sessionLocation: () => ({}) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: {} }))
vi.mock('./agentHistoryRuntime', () => ({ get agentHistory() { return fixture.history } }))

let saved: Record<string, AgentHistory>
const history = () => fixture.history as ReturnType<typeof createAgentHistory>
/** As a launch of the app: what was saved is loaded again, nothing is remembered. */
async function launch() {
  vi.resetModules()
  fixture.history = createAgentHistory(id => structuredClone(saved[id] ?? { resources: [], files: [] }), (id, value) => { saved[id] = structuredClone(value) })
  fixture.reads = fixture.given = 0
  return (await import('./agentSkillHistoryRuntime')).hydrateAgentSkills
}
beforeEach(() => { saved = {}; fixture.text = ''; fixture.fail = false })

const at = (n: number) => `2026-10-08T12:00:0${n}.000Z`
const line = (value: object) => JSON.stringify(value) + '\n'
const command = (name: string, n = 0) => line({ type: 'message', timestamp: at(n), message: { role: 'user', content: `<skill name="${name}" location="/skills/${name}/SKILL.md">\nInstructions\n</skill>` } })
const call = (id: string, path: string, n: number) => line({ type: 'message', timestamp: at(n), message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path } }] } })
const answer = (id: string, n: number) => line({ type: 'message', timestamp: at(n), message: { role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: 'Instructions' }] } })
const header = line({ type: 'session', cwd: '/work' })
const names = () => history().get('lead').skills?.map(skill => skill.name)
const FILE = '/sessions/chat.jsonl', access = { scopeId: 'test' }

test('hydrates and coalesces saved sessions once per actor, without starting Pi', async () => {
  fixture.text = header + command('saved')
  const hydrate = await launch()
  const remote = 'cooperate-runtime://remote/sessions/chat.jsonl'
  await Promise.all([hydrate('lead', remote, access), hydrate('lead', remote, access)])
  await hydrate('lead', remote, access)
  expect(fixture.reads).toBe(1)
  expect(history().get('lead').skills).toStrictEqual([{ name: 'saved', path: 'cooperate-runtime://remote/skills/saved/SKILL.md', lastAt: at(0) }])
  expect(history().get('other').skills).toStrictEqual([])
})

test('retains existing skills when a transcript is unavailable and retries on recovery', async () => {
  fixture.text = header + command('saved')
  const hydrate = await launch()
  history().skill('lead', { name: 'existing', path: '/skills/existing/SKILL.md', lastAt: '2026-10-08T13:00:00.000Z' })
  fixture.fail = true
  await hydrate('lead', FILE, access)
  expect(names()).toStrictEqual(['existing'])
  expect(history().get('lead').skillsRead).toBeUndefined()
  fixture.fail = false
  await hydrate('lead', FILE, access)
  expect(names()).toStrictEqual(['existing', 'saved'])
})

test('after a restart reads nothing of an unchanged conversation, and only what was added to a longer one', async () => {
  fixture.text = header + command('first') + line({ type: 'message', message: { role: 'assistant', content: 'x'.repeat(100_000) } })
  await (await launch())('lead', FILE, access)
  await (await launch())('lead', FILE, access)
  expect(fixture.given).toBe(0)
  expect(names()).toStrictEqual(['first'])
  const more = command('second', 1)
  fixture.text += more
  await (await launch())('lead', FILE, access)
  expect(fixture.given).toBe(more.length)
  expect(names()).toStrictEqual(['second', 'first'])
})

test('a path in what was added is taken from the folder the conversation started in', async () => {
  fixture.text = header + command('first')
  await (await launch())('lead', FILE, access)
  fixture.text += call('c', 'skills/near/SKILL.md', 1) + answer('c', 2)
  await (await launch())('lead', FILE, access)
  expect(history().get('lead').skills?.[0]).toMatchObject({ name: 'near', path: '/work/skills/near/SKILL.md' })
})

test('a skill whose answer came later is still found; one whose turn ended is not waited for', async () => {
  fixture.text = header + call('late', '/skills/late/SKILL.md', 1)
  await (await launch())('lead', FILE, access)
  expect(names()).toStrictEqual([])
  fixture.text += answer('late', 2)
  await (await launch())('lead', FILE, access)
  expect(names()).toStrictEqual(['late'])
  fixture.text += call('stopped', '/skills/stopped/SKILL.md', 3) + line({ type: 'message', timestamp: at(4), message: { role: 'user', content: 'never mind' } })
  await (await launch())('lead', FILE, access)
  await (await launch())('lead', FILE, access)
  expect(fixture.given).toBe(0)
})

test('reads a conversation whole when it was replaced by a shorter one, is another one, or the mark is not one', async () => {
  fixture.text = header + command('first') + command('second', 1)
  await (await launch())('lead', FILE, access)
  fixture.text = header + command('replaced', 2)
  await (await launch())('lead', FILE, access)
  expect(names()).toStrictEqual(['replaced', 'second', 'first'])
  await (await launch())('lead', '/sessions/other.jsonl', access)
  expect(fixture.given).toBe(fixture.text.length)
  saved.lead.skillsRead = { file: FILE, end: -1, cwd: '/work' }
  await (await launch())('lead', FILE, access)
  expect(fixture.given).toBe(fixture.text.length)
})

test('a line still being written is read when it is whole', async () => {
  const whole = command('whole', 1)
  fixture.text = header + whole.slice(0, 40)
  await (await launch())('lead', FILE, access)
  expect(names()).toStrictEqual([])
  fixture.text = header + whole
  await (await launch())('lead', FILE, access)
  expect(names()).toStrictEqual(['whole'])
})
