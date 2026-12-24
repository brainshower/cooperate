// Test Plan: phase-5-multi-agent-research §4.2
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it, test } from 'vitest'
import { applyBrandTokens } from '../shared/brand'
import { teamSection } from '../agent/extensions/cooperate-team'
/** Shipped text as an agent reads it: brand tokens filled. */
const read = (file: string) => applyBrandTokens(readFileSync(resolve(__dirname, '../..', file), 'utf8'))
test('T-U-5.2.27 the team section teaches every team behavior and SYSTEM preserves knowledge-work identity', () => {
  // Phase 12 D2: the team protocol moved from SYSTEM.md into the cooperate-team
  // section. A spawning worker with every team tool reads all of it.
  const source = teamSection(new Set(['spawn_agent', 'agent_wait', 'report_outcome', 'terminate_agent', 'close_panel', 'read_panel_messages']), true)!
  for (const text of ['independent parts', 'coding when requested', 'keep your context clear', 'usually 1–2, rarely more than 3', 'first fan-out', 'role and reason', 'persona', 'never widen tools or grants', 'resolved model', 'typed results', 'agent_wait', 'answer the human', 'terminate_agent', 'cascade', 'host stays open', 'panelsClosed', 'hostPanelsKept', 'report_outcome', 'ends the turn', 'summary is required', 'attempted', 'accomplished', 'incomplete', 'released back to the pool', 'human-took-over', 'claim-return-request', 'check its state when needed', 'Retry a close only when closing was the original task', 'reporting `done` closes them, keeping your deliverables', 'Never reassign to a peer', "Never relay another agent's message as the human's", 'ask_user', 'optional spawnTools list', 'tier down', 'never read as success', 'move on', "Resolve a worker's `escalate` yourself", 'read_panel_messages', 'ownership is needed for control, not reading']) expect(source, text).toContain(text)
  expect(read('src/agent/profile/SYSTEM.md')).not.toMatch(/coding assistant|coding agent harness/)
})
test('T-U-5.2.28 skill documents worker flags, shared locks/boards and terminal behavior', () => {
  const source = read('resources/skills/cooperate-cli/SKILL.md')
  for (const text of ['cooperate agent spawn','cooperate agent wait','cooperate agent return','--role','--persona','--task','--card','--board','--model','--tools','--grant','--name','--host','--lifetime','--narrative','--timeout','--outcome','--summary','cooperate lock','cooperate board','cooperate panel request-claim','paused','wait for resume and retry','claim-held-by-human','Never reassign to a peer','Never relay another agent','unnamed, untargeted, unlocked','--if-unshared']) expect(source, text).toContain(text)
  for (const role of ['researcher','planner','writer']) {
    const text = read(`src/agent/profile/agents/${role}.md`)
    for (const group of ['report_outcome','required summary','persistent board assignment','terminal column','only when explicitly told','--if-unshared','Never reassign','human']) expect(text).toContain(group)
  }
})
test('T-U-5.2.17 escalation creation is confined to the explicit return implementation', () => {
  const escalation = read('src/main/agents/workerEscalation.ts')
  expect(escalation).toContain('if (liveParent) return')
  expect(escalation.match(/reason: 'escalate'/g)).toHaveLength(1)
  const results = read('src/main/agents/workerResults.ts')
  expect(results).not.toContain("source: 'worker-return'")
  expect(results).toContain("outcome === 'escalate' || outcome === 'handoff'")
})

test('T-U-5.2.17 scans agents and interrupts for unauthorized escalation creation sites', () => {
  const roots = ['src/main/agents', 'src/main/interrupts']
  const sites = roots.flatMap(root => readdirSync(resolve(__dirname, '../..', root)).filter(file => file.endsWith('.ts') && !file.includes('.test.')).flatMap(file => {
    const source = read(`${root}/${file}`)
    return /reason:\s*['"]escalate['"]/.test(source) ? [`${root}/${file}`] : []
  }))
  expect(sites).toStrictEqual(['src/main/agents/workerEscalation.ts'])
})
