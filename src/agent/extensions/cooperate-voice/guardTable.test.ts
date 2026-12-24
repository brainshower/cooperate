import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
vi.mock('../../../main/actorStore', () => ({ actorStore: { getActor: vi.fn(), listActors: () => [], subscribe: vi.fn() } }))
import { pauseBlocksMethod } from '../../../main/agents/pauseStore'
import { TOOL_MANIFEST } from '../../../shared/toolManifest'
import { DATA_COMMAND_NAMES } from '../../../shared/dataCommands'
import { EXTENSION_COMMAND_NAMES } from '../../../shared/extensionCommands'
import { CATE_GUARD_TABLE, GUARD_EXEMPT, GUARD_TABLE, isGuarded, PI_GUARD_TABLE } from './guardTable'

const EXTENSIONS = path.resolve('src/agent/extensions')

/** Every tool a Cate extension registers, with the host method where the
 *  source states one, read from the extension sources themselves. */
function registeredTools(): Map<string, { extension: string; method?: string }> {
  const found = new Map<string, { extension: string; method?: string }>()
  for (const extension of readdirSync(EXTENSIONS)) {
    const dir = path.join(EXTENSIONS, extension)
    if (!statSync(dir).isDirectory() || extension === 'cooperate-voice') continue
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
      const source = readFileSync(path.join(dir, file), 'utf8')
      if (!source.includes('registerTool')) continue
      const namespace = extension === 'cooperate-map' ? TOOL_MANIFEST.map.hostNamespace : extension === 'cooperate-kanban' ? TOOL_MANIFEST.board.hostNamespace : extension === 'cooperate-artifact' ? 'cate.artifact' : undefined
      // { name: 'tool', method: 'cate.x.y', … } and registerTool({ name: 'tool', … })
      for (const match of source.matchAll(/\bname:\s*['"]([a-z][a-z_]*)['"]\s*,(?:\s*method:\s*['"]([A-Za-z.]+)['"])?/g)) {
        found.set(match[1], { extension, ...(match[2] ? { method: match[2] } : {}) })
      }
      // ['tool', 'operation' | 'cate.x.y', …] tuples
      for (const match of source.matchAll(/^\s*(?:for \(const \[[^\]]*\] of \[)?\[\s*'([a-z][a-z_]*)',\s*'([A-Za-z.]+)'/gm)) {
        found.set(match[1], { extension, method: match[2].includes('.') ? match[2] : `${namespace}.${match[2]}` })
      }
      for (const match of source.matchAll(/\],\s*\[\s*'([a-z][a-z_]*)',\s*'(cate\.[A-Za-z.]+)'/g)) {
        found.set(match[1], { extension, method: match[2] })
      }
    }
  }
  // cooperate-data and cooperate-extensions register one tool per entry of their command table.
  for (const command of DATA_COMMAND_NAMES) found.set(`data_${command}`, { extension: 'cooperate-data', method: `cate.data.${command}` })
  for (const command of EXTENSION_COMMAND_NAMES) found.set(`extension_${command}`, { extension: 'cooperate-extensions', method: `cate.extension.${command}` })
  return found
}

test('T-U-093 every Cate tool in the extension sources is classified, with the host method its source names', () => {
  const tools = registeredTools()
  expect(tools.size).toBeGreaterThan(40)
  for (const name of ['map_apply', 'map_create', 'board_add', 'board_edit', 'board_move', 'browser_navigate', 'spawn_agent', 'close_panel', 'terminal_type', 'terminal_press', 'ask_user', 'agent_wait', 'plan_complete', 'lock_acquire']) {
    expect(tools.has(name), `${name} found in the sources`).toBe(true)
  }
  for (const [name, tool] of tools) {
    expect(CATE_GUARD_TABLE, `${name} (${tool.extension}) is missing from the guard table`).toBeDefined()
    if (tool.method) expect(CATE_GUARD_TABLE[name].method, `${name} host method`).toBe(tool.method)
  }
  // Nothing in the table that no extension registers.
  expect(Object.keys(CATE_GUARD_TABLE).sort()).toEqual([...tools.keys()].sort())
})

test('T-U-093 the guarded set equals the tools whose host method pauseBlocksMethod marks as a write, minus set_goal, report_outcome and ask_user', () => {
  const exempt = new Set<string>(GUARD_EXEMPT)
  expect([...exempt].sort()).toEqual(['ask_user', 'report_outcome', 'set_goal'])
  for (const [name, entry] of Object.entries(CATE_GUARD_TABLE)) {
    const write = entry.method !== null && pauseBlocksMethod(entry.method, entry.sample ?? {})
    expect(entry.guarded, `${name} → ${entry.method}`).toBe(write && !exempt.has(name))
    expect(isGuarded(name)).toBe(entry.guarded)
  }
  // §7.9's named examples.
  for (const name of ['map_apply', 'map_create', 'board_add', 'board_edit', 'board_move', 'browser_navigate', 'spawn_agent', 'close_panel']) expect(isGuarded(name), name).toBe(true)
  for (const name of ['set_goal', 'report_outcome', 'ask_user', 'agent_wait', 'map_read', 'board_show', 'browser_read']) expect(isGuarded(name), name).toBe(false)
  // set_goal is a host write that the exemption, not the classification, lets through.
  expect(pauseBlocksMethod('cate.agent.setGoal', {})).toBe(true)
})

test("T-U-093 Pi's write and edit are guarded; bash and every read never are; an unknown tool is not", () => {
  expect(Object.entries(PI_GUARD_TABLE).filter(([, entry]) => entry.guarded).map(([name]) => name).sort()).toEqual(['edit', 'write'])
  for (const name of ['read', 'bash', 'grep', 'find', 'ls']) expect(isGuarded(name), name).toBe(false)
  expect(isGuarded('write')).toBe(true)
  expect(isGuarded('edit')).toBe(true)
  expect(isGuarded('some_mcp_tool')).toBe(false)
  expect(Object.keys(GUARD_TABLE)).toHaveLength(Object.keys(PI_GUARD_TABLE).length + Object.keys(CATE_GUARD_TABLE).length)
})

// PPTX Presentations Test Plan §4.2.1 (REQ-004 AC6).
test('T-U-019 the deck tools: outline and render are reads, run and pdf write', () => {
  expect(CATE_GUARD_TABLE.pptx_outline).toEqual({ method: 'cate.pptx.outline', guarded: false })
  expect(CATE_GUARD_TABLE.pptx_render).toEqual({ method: 'cate.pptx.render', guarded: false })
  expect(CATE_GUARD_TABLE.pptx_run).toEqual({ method: 'cate.pptx.run', guarded: true })
  expect(CATE_GUARD_TABLE.pptx_pdf).toEqual({ method: 'cate.pptx.pdf', guarded: true })
})
