// SpawnWorkersDialog — the person's Spawn workers form: what it asks for, the worker spec it builds, and how a refusal is shown
// Test Plans: phase-5-multi-agent-research §4.2, always-on-server §4.7.1, settings-reorg §4.6.1
// NO-TRACE: the short goal a person's spawn needs has no plan case of its own.
//
// Rendered with Testing Library. The spawn options, the board state and the spawn itself go
// through the preload bridge (`window.electronAPI`, faked).

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, test, vi } from 'vitest'
import type { BoardStatePayload } from '../../shared/boardBridge'
import type { HumanSpawnOptions } from '../../shared/teams'
import { snapshot } from '../kanban/fixtures.test-support'
import { SpawnWorkersDialog, workerSpecFromForm, type SpawnForm } from './SpawnWorkersDialog'

type Api = Window['electronAPI']
const form: SpawnForm = { goal: 'Find evidence', role: 'researcher', persona: 'Be skeptical', count: 2, mode: 'task', task: 'Read sources', cardIds: [], board: '', model: 'faux/faux-1', host: 'pi', lifetime: 'one-shot' }
const fauxOptions: HumanSpawnOptions = { roles: [{ name: 'researcher', description: 'Research', model: 'faux/faux-1' }], models: [{ provider: 'faux', id: 'faux-1', name: 'Faux' }] } as never
const labOptions: HumanSpawnOptions = { roles: [{ name: 'researcher', description: 'Research' }], models: [{ provider: 'lab', id: 'lab-model', name: 'Lab' }], defaultModel: 'lab/lab-model' } as never

/** The bridge the dialog uses; each test overrides what it needs. */
function stubApi(overrides: Partial<Pick<Api, 'teamSpawnOptions' | 'boardState' | 'teamSpawn'>> = {}) {
  const api = {
    teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => fauxOptions),
    boardState: vi.fn<Api['boardState']>(async () => ({ boards: [snapshot([])] }) as unknown as BoardStatePayload),
    teamSpawn: vi.fn<Api['teamSpawn']>(async () => ({ ok: true, workers: [] }) as never),
    ...overrides,
  }
  vi.stubGlobal('electronAPI', api)
  return api
}

/** Render the dialog and wait for its spawn options to arrive (the Role list fills from them). */
async function renderDialog(onClose = vi.fn<() => void>()) {
  render(<SpawnWorkersDialog workspaceId="ws" onClose={onClose} />)
  await screen.findByRole('option', { name: 'researcher' })
}

const field = (name: string) => screen.getByRole('combobox', { name })

test.each([
  ['an empty goal', { goal: '' }],
  ['a goal over 110 characters', { goal: 'x'.repeat(111) }],
])('refuses %s: a person\'s spawn needs a short goal of its own', (_, change) => {
  expect(() => workerSpecFromForm({ ...form, ...change })).toThrow('Enter a goal of up to 110 characters')
})

test('trims the goal', () => {
  expect(workerSpecFromForm({ ...form, goal: ' Find evidence ' }).goal).toBe('Find evidence')
})

// Requirement: REQ-052: Before it spawns, the Spawn workers dialog shall show the composed team, `<count> × <role>` and the resolved model.
describe('T-U-5.2.58 the dialog shows the team it will spawn', () => {
  it('shows the composed team, the count, role and resolved model, once a role is chosen', async () => {
    const user = userEvent.setup()
    stubApi()
    await renderDialog()

    await user.selectOptions(field('Role'), 'researcher')

    expect(screen.getByText('1 × researcher · faux/faux-1')).toBeVisible()
  })

  it.each([
    ['the role\'s own model', { roles: [{ name: 'researcher', model: 'faux/faux-2' }], models: [{ provider: 'faux', id: 'faux-1', name: 'One' }, { provider: 'faux', id: 'faux-2', name: 'Two' }] }, 'faux/faux-2'],
    ['the default model when the role names none', { roles: [{ name: 'researcher' }], models: [{ provider: 'faux', id: 'faux-1', name: 'One' }, { provider: 'faux', id: 'faux-2', name: 'Two' }], defaultModel: 'faux/faux-2' }, 'faux/faux-2'],
    ['the first model when neither names one', { roles: [{ name: 'researcher' }], models: [{ provider: 'faux', id: 'faux-1', name: 'One' }, { provider: 'faux', id: 'faux-2', name: 'Two' }] }, 'faux/faux-1'],
  ])('choosing a role fills in %s', async (_, options, model) => {
    const user = userEvent.setup()
    stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => options as never) })
    await renderDialog()

    await user.selectOptions(field('Role'), 'researcher')

    expect(screen.getByText(`1 × researcher · ${model}`)).toBeVisible()
  })

  it('a model picked from the menu replaces the role\'s', async () => {
    const user = userEvent.setup()
    stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => ({ roles: [{ name: 'researcher', model: 'faux/faux-1' }], models: [{ provider: 'faux', id: 'faux-1', label: 'One' }, { provider: 'faux', id: 'faux-2', label: 'Two' }] }) as never) })
    await renderDialog()
    await user.selectOptions(field('Role'), 'researcher')

    await user.click(screen.getByRole('button', { name: /^Model: One/ }))
    await user.click(screen.getByRole('button', { name: /^Two/ }))

    expect(screen.getByText('1 × researcher · faux/faux-2')).toBeVisible()
  })
})

// Requirement: REQ-047: When no provider is connected, the Spawn workers dialog's model picker shall offer "Connect a provider…" and its closed button shall read "Connect a model".
test('T-I-171 with no models, the model button reads "Connect a model", stays enabled, and offers one way to connect', async () => {
  const user = userEvent.setup()
  stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => ({ roles: [], models: [] }) as never) })
  render(<SpawnWorkersDialog workspaceId="ws" onClose={vi.fn<() => void>()} />)

  const trigger = await screen.findByRole('button', { name: 'Model: Connect a model' })
  expect(trigger).toBeEnabled()
  await user.click(trigger)

  expect(screen.getAllByRole('button', { name: 'Connect a provider…' })).toHaveLength(1)
})

// Requirement: REQ-052: The Spawn workers dialog shall require a role, keep the persona an independent optional override, bound the count to 1–8, assign exactly one of a task, cards or a board, and report a spawn failure inline rather than discarding it.
describe('T-U-5.2.32 the spawn form builds one worker spec: role required, persona independent, one assignment, failures shown', () => {
  it('maps a task form to a spec with the role, the persona and the task', () => {
    expect(workerSpecFromForm(form)).toStrictEqual({ goal: 'Find evidence', role: 'researcher', persona: 'Be skeptical', task: 'Read sources', model: 'faux/faux-1', host: 'pi', lifetime: 'one-shot' })
  })

  it('trims the task', () => {
    expect(workerSpecFromForm({ ...form, task: ' Read sources ' })).toHaveProperty('task', 'Read sources')
  })

  it('leaves the persona out when none is given', () => {
    expect(workerSpecFromForm({ ...form, persona: '  ' })).not.toHaveProperty('persona')
  })

  it('maps a board to a persistent worker with the board and no task', () => {
    const spec = workerSpecFromForm({ ...form, mode: 'board', board: 'brd_one' })

    expect(spec).toMatchObject({ board: 'brd_one', lifetime: 'persistent' })
    expect(spec).not.toHaveProperty('task')
  })

  it('maps cards to the card ids and no board', () => {
    const spec = workerSpecFromForm({ ...form, mode: 'cards', cardIds: ['a', 'b'] })

    expect(spec).toHaveProperty('cardIds', ['a', 'b'])
    expect(spec).not.toHaveProperty('board')
  })

  it.each([
    ['no role', { role: '' }, 'Choose a role'],
    ['nine workers', { count: 9 }, 'Choose between 1 and 8 workers'],
    ['no workers', { count: 0 }, 'Choose between 1 and 8 workers'],
    ['no model', { model: '' }, 'Choose a model'],
    ['an empty task', { task: '  ' }, 'Describe the task'],
    ['fewer cards than workers', { mode: 'cards', cardIds: ['a'] }, 'Choose at least one card per worker'],
    ['no board', { mode: 'board', board: '' }, 'Choose a board'],
  ] satisfies Array<[string, Partial<SpawnForm>, string]>)('refuses %s', (_, change, message) => {
    expect(() => workerSpecFromForm({ ...form, ...change })).toThrow(message)
  })

  it('a form missing its role says so in the dialog and spawns nothing', async () => {
    const user = userEvent.setup()
    const api = stubApi()
    await renderDialog()

    await user.click(screen.getByRole('button', { name: 'Spawn workers' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Choose a role')
    expect(api.teamSpawn).not.toHaveBeenCalled()
  })

  it('a spawn that fails is shown inline, in the theme\'s error colour, and the dialog stays open', async () => {
    const user = userEvent.setup()
    const api = stubApi({ teamSpawn: vi.fn<Api['teamSpawn']>(async () => ({ ok: false, code: 'spawn-failed', message: 'Worker could not start' }) as never) })
    const onClose = vi.fn<() => void>()
    await renderDialog(onClose)

    await user.selectOptions(field('Role'), 'researcher')
    await user.selectOptions(field('Work from'), 'A board')
    await user.selectOptions(field('Board'), 'Research')
    await user.type(screen.getByRole('textbox', { name: 'Goal' }), 'Find evidence')
    await user.click(screen.getByRole('button', { name: 'Spawn workers' }))

    expect(api.teamSpawn).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', panelId: undefined, count: 1, spec: { goal: 'Find evidence', role: 'researcher', model: 'faux/faux-1', host: 'pi', lifetime: 'persistent', board: 'board:one' } })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Worker could not start')
    // The error line's colour token is a redline check (finding UNIT-017): not a fixed red (2.64 : 1 on the light card).
    expect(alert).toHaveClass('text-status-failed')
    expect(alert.className).not.toMatch(/\btext-red-/)
    expect(onClose).not.toHaveBeenCalled()
  })
})

// Requirement: REQ-047: Every model entry in the Spawn workers picker and its closed button shall show the full label "<model> · <how it's paid>", derived from the entry's method.
describe('T-I-154 Spawn workers labels each model with how it is paid for, the same in the closed button and the menu', () => {
  it.each([
    ['anthropic', 'oauth', 'Claude subscription'],
    ['openai-codex', 'oauth', 'ChatGPT subscription'],
    ['github-copilot', 'oauth', 'GitHub Copilot'],
    ['groq', 'api_key', 'API key'],
    ['local', 'custom', 'Local endpoint'],
  ])('for %s (%s): "%s"', async (provider, method, payment) => {
    const user = userEvent.setup()
    stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => ({
      roles: [{ name: 'researcher', model: `${provider}/test-model` }],
      models: [{ provider, id: 'test-model', label: 'Example model', method, endpointName: method === 'custom' ? 'Local endpoint' : undefined }],
    }) as never) })
    await renderDialog()
    const label = `Example model · ${payment}`

    await user.selectOptions(field('Role'), 'researcher')
    const trigger = screen.getByRole('button', { name: `Model: ${label}` })
    expect(trigger).toHaveTextContent(label)
    await user.click(trigger)
    await user.type(screen.getByRole('textbox', { name: 'Search models' }), 'model')
    // The menu entry's accessible name drops the space before "·" (its label is split across spans).
    const menuChoice = screen.getAllByRole('button', { name: `Example model· ${payment}` }).find(button => button !== trigger)

    // The menu is drawn outside the form, so the dialog's scrolling can't clip it.
    expect(within(screen.getByRole('form', { name: 'Spawn workers' })).queryByRole('textbox', { name: 'Search models' })).not.toBeInTheDocument()
    expect(menuChoice).toHaveTextContent(label)
    await user.click(menuChoice!)
    expect(screen.getByRole('button', { name: `Model: ${label}` })).toHaveTextContent(label)
  })
})

// Covers: T-I-23.2.50
// Requirement (draft): DGAP-019: While the workspace is joined, the Spawn workers dialog shall read no boards, offer Selected cards and A board off with the reason shown, and still spawn a task; in a local workspace whose boards can't be read, it shall show the read's message and keep Selected cards, A board, the roles and the models.
describe('the dialog keeps its roles and models when a workspace\'s boards can\'t be read here (GAP-075)', () => {
  it('a joined workspace: no boards read, Cards and Board off with the reason shown, and a task still spawns', async () => {
    const user = userEvent.setup()
    const api = stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => ({ ...labOptions, joined: true }) as never) })
    await renderDialog()

    expect(screen.getByRole('option', { name: 'A task' })).toBeEnabled()
    expect(screen.getByRole('option', { name: 'Selected cards' })).toBeDisabled()
    expect(screen.getByRole('option', { name: 'A board' })).toBeDisabled()
    expect(screen.getByText('Selected cards and boards work only in local workspaces.')).toBeVisible()
    expect(api.boardState).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.selectOptions(field('Role'), 'researcher')
    await user.type(screen.getByRole('textbox', { name: 'Goal' }), 'Read the notes')
    await user.type(screen.getByRole('textbox', { name: 'Task' }), 'Read them')
    await user.click(screen.getByRole('button', { name: 'Spawn workers' }))

    expect(api.teamSpawn).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', panelId: undefined, count: 1, spec: { goal: 'Read the notes', role: 'researcher', task: 'Read them', model: 'lab/lab-model', host: 'pi', lifetime: 'one-shot' } })
  })

  it('a local workspace whose boards fail to read: the read\'s message is shown, Cards and Board stay offered, the roles and models stay', async () => {
    const user = userEvent.setup()
    // The joined line's own text on purpose: the dialog decides joined-ness from the options' answer, not from the error.
    stubApi({ teamSpawnOptions: vi.fn<Api['teamSpawnOptions']>(async () => labOptions), boardState: vi.fn<Api['boardState']>(async () => { throw new Error('Boards require a local workspace folder') }) })
    await renderDialog()

    await expect(screen.findByRole('alert')).resolves.toHaveTextContent('Boards require a local workspace folder')
    expect(screen.getByRole('option', { name: 'Selected cards' })).toBeEnabled()
    expect(screen.getByRole('option', { name: 'A board' })).toBeEnabled()
    expect(screen.queryByText('Selected cards and boards work only in local workspaces.')).not.toBeInTheDocument()
    await user.selectOptions(field('Role'), 'researcher')
    expect(screen.getByText('1 × researcher · lab/lab-model')).toBeVisible()
  })
})
