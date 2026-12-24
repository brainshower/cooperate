import { expect } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { stringify } from 'yaml'
import { expandWorkspaceTree, launchBoardFixture } from './board'
import { runCate } from './workspace-cli-terminal'
import type { SpawnedWorker } from '../../src/shared/teams'

export async function launchTeamFixture(mode: 'done' | 'escalate' | 'hold' = 'done', grantSpawn = true) {
  const f = await launchBoardFixture()
  await f.page.evaluate(async () => { await window.electronAPI.settingsSet('cliTerminalInputEnabled', true); await window.electronAPI.settingsSet('cliBrowserControlEnabled', true) })
  await runCate(f.page, f.terminal, 'agent', 'name', 'Orchestrator')
  if (grantSpawn) await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), f.actor.id)
  await expandWorkspaceTree(f.page)
  const control = path.join(f.workspace, '.team-control'); mkdirSync(control)
  const roles = path.join(f.userData, 'agent', 'profile', 'agents'); mkdirSync(roles, { recursive: true })
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  const command = ['/bin/sh', path.resolve('e2e/fixtures/worker.sh'), process.execPath, path.resolve('e2e/fixtures/team-worker.cjs')].map(quote).join(' ') + ` {task} ${quote(mode)} ${quote(control)}`
  writeFileSync(path.join(roles, 'fixture-worker.md'), `---\n${stringify({ name: 'fixture-worker', description: 'E2E fixture worker', tools: 'read', spawnTools: 'read, board_*', host: 'terminal', model: 'fixture/model', command })}---\nWork on the assigned card.\n\n## Default persona\nFixture worker.\n`)
  return { ...f, control,
    release() { writeFileSync(path.join(control, 'release'), '') },
    info() { return readdirSync(control).filter(file => file.endsWith('.json')).map(file => JSON.parse(readFileSync(path.join(control, file), 'utf8')) as { actorId: string; card?: string; browser?: string }) },
    async spawn(card: string, name: string): Promise<SpawnedWorker> {
      const value = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'spawn', '--goal', 'Complete the assigned card', '--role', 'fixture-worker', '--host', 'terminal', '--card', card, '--name', name)) as SpawnedWorker
      expect(value.actorId).toBeTruthy()
      await expect.poll(() => readdirSync(control).some(file => file.endsWith('.json') && JSON.parse(readFileSync(path.join(control, file), 'utf8')).actorId === value.actorId), { timeout: 30000 }).toBe(true)
      return value
    },
  }
}
