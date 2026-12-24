import { expect, test } from 'vitest'
import { createAgentHistory } from './agentHistory'
import { createAgentSkillRecorder, replaySkillTranscript } from './agentSkillRecording'

const at = '2026-10-08T12:00:00.000Z'
const content = (text: string) => [{ type: 'text', text }]
function setup(runtimeId = 'local') {
  const history = createAgentHistory()
  const recorder = createAgentSkillRecorder({ cwd: '/repo', runtimeId, record: entry => history.skill('lead', entry) })
  return { history, recorder }
}
function read(recorder: ReturnType<typeof createAgentSkillRecorder>, id: string, path: string, text: string, isError = false) {
  recorder.event({ type: 'tool_execution_start', toolName: 'read', toolCallId: id, args: { path } }, at)
  recorder.event({ type: 'tool_execution_end', toolName: 'read', toolCallId: id, isError, result: { content: content(text) } }, at)
}

test('records successful skill reads by frontmatter name and resolved runtime path', () => {
  const { history, recorder } = setup('srv_remote')
  recorder.event({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'a', args: { path: '~/skills/folder/SKILL.md' } }, at)
  recorder.observe('a', '/home/user/skills/folder/SKILL.md')
  recorder.event({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'a', result: { content: content('---\nname: "real-name"\ndescription: text\n---\nInstructions') } }, at)
  expect(history.get('lead').skills).toStrictEqual([{ name: 'real-name', path: 'cooperate-runtime://srv_remote/home/user/skills/folder/SKILL.md', lastAt: at }])
})

test('ignores failed reads, ordinary files, installs, and mere mentions', () => {
  const { history, recorder } = setup()
  read(recorder, 'fail', 'skills/fail/SKILL.md', 'missing', true)
  read(recorder, 'ordinary', 'README.md', 'Please use skills/research/SKILL.md')
  recorder.event({ type: 'message_end', message: { role: 'assistant', content: content('Loaded skill research') } }, at)
  recorder.event({ type: 'message_end', message: { role: 'user', content: '/skill:missing' } }, at)
  recorder.event({ type: 'tool_execution_start', toolName: 'write', toolCallId: 'write', args: { path: 'skills/new/SKILL.md' } }, at)
  recorder.event({ type: 'tool_execution_end', toolName: 'write', toolCallId: 'write', result: { content: content('ok') } }, at)
  expect(history.get('lead').skills).toStrictEqual([])
})

test('uses folder fallback and metadata for flat skill files without listing unused skills', () => {
  const { history, recorder } = setup()
  recorder.commands([{ name: 'skill:flat-name', source: 'skill', sourceInfo: { path: '/repo/flat.md' } }])
  expect(history.get('lead').skills).toStrictEqual([])
  read(recorder, 'fallback', 'skills/folder/SKILL.md', 'body without frontmatter')
  read(recorder, 'flat', './flat.md', 'body')
  expect(history.get('lead').skills?.map(skill => skill.name).sort()).toStrictEqual(['flat-name', 'folder'])
})

test('records expanded skill messages, deduplicating repeated uses across compaction', () => {
  const { history, recorder } = setup()
  const message = { role: 'user', content: content('<skill name="research" location="/repo/skills/research/SKILL.md">\nReferences are relative to /repo/skills/research.\n\nInstructions\n</skill>\n\nDo research') }
  recorder.event({ type: 'message_end', message }, at)
  recorder.event({ type: 'compaction_end' }, at)
  recorder.event({ type: 'message_end', message }, '2026-10-08T13:00:00.000Z')
  expect(history.get('lead').skills).toStrictEqual([{ name: 'research', path: '/repo/skills/research/SKILL.md', lastAt: '2026-10-08T13:00:00.000Z' }])
  recorder.event({ type: 'message_end', message: { role: 'user', content: 'Example:\n' + message.content[0].text } }, at)
  expect(history.get('lead').skills).toHaveLength(1)
})

test('replays raw transcripts including pre-compaction reads without replaying failed calls', () => {
  const { history } = setup()
  const raw = [
    { type: 'session', cwd: '/saved/repo' },
    { type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'skills/old/SKILL.md' } }] } },
    { type: 'message', timestamp: at, message: { role: 'toolResult', toolCallId: 'a', toolName: 'read', content: content('---\nname: historic\n---\nBody'), isError: false } },
    { type: 'compaction' },
    { type: 'message', timestamp: at, message: { role: 'user', content: '<skill name="second" location="/saved/second/SKILL.md">\nInstructions\n</skill>' } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n{"incomplete"'
  replaySkillTranscript(raw, 'srv_remote', entry => history.skill('lead', entry))
  replaySkillTranscript(raw, 'srv_remote', entry => history.skill('lead', entry))
  expect(history.get('lead').skills).toStrictEqual([
    { name: 'historic', path: 'cooperate-runtime://srv_remote/saved/repo/skills/old/SKILL.md', lastAt: at },
    { name: 'second', path: 'cooperate-runtime://srv_remote/saved/second/SKILL.md', lastAt: at },
  ])
})

test('upgrades a partial-read folder fallback to frontmatter and preserves it on later partial reads', () => {
  const { history, recorder } = setup()
  function load(id: string, offset: number, text: string, at: string) {
    recorder.event({ type: 'tool_execution_start', toolName: 'read', toolCallId: id, args: { path: '/repo/skills/folder/SKILL.md', offset } }, at)
    recorder.event({ type: 'tool_execution_end', toolName: 'read', toolCallId: id, result: { content: content(text) } }, at)
  }
  load('partial', 20, 'Instructions', '2026-10-08T12:00:00.000Z')
  expect(history.get('lead').skills?.[0].name).toBe('folder')
  load('full', 1, '---\nname: declared-name\n---\nInstructions', '2026-10-08T12:01:00.000Z')
  expect(history.get('lead').skills?.[0].name).toBe('declared-name')
  load('partial-again', 30, 'More instructions', '2026-10-08T12:02:00.000Z')
  expect(history.get('lead').skills?.[0].name).toBe('declared-name')
})

test('keeps a persisted declared name when a resumed conversation reads only a later portion', () => {
  const history = createAgentHistory()
  history.skill('lead', { name: 'declared-name', path: '/repo/skills/folder/SKILL.md', lastAt: '2026-10-08T11:00:00.000Z' })
  const recorder = createAgentSkillRecorder({ cwd: '/repo', runtimeId: 'local', previousSkills: history.get('lead').skills, record: entry => history.skill('lead', entry) })
  read(recorder, 'partial', 'skills/folder/SKILL.md', 'Later instructions')
  expect(history.get('lead').skills?.[0].name).toBe('declared-name')
})
