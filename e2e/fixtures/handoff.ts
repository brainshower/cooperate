import { expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { launchMapFixture } from './map-app'
import { launchBoardFixture } from './board'
import { cate, runCate, runInCateTerminal } from './workspace-cli-terminal'
import { writeFauxExtension } from '../../src/test/piHarness/fauxExtension'

export async function handoffFixture(kind: 'map' | 'board') {
  const f = kind === 'map' ? await launchMapFixture() : await launchBoardFixture()
  try {
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    expect(workspaceId, 'Handoff fixture has a selected workspace').toBeTruthy()
    const scripts = path.join(f.workspace, '.handoff-provider')
    await fs.mkdir(scripts)
    const extension = await writeFauxExtension(scripts, Array.from({ length: 8 }, () => ({ type: 'message' as const, text: 'handoff-owner-awake' })))
    // Pi discovers workspace extensions through its normal config directory.
    const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
    await fs.mkdir(extensions, { recursive: true })
    const source = (await fs.readFile(extension, 'utf8')).replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`).replace("const responses = []", `pi.on('before_agent_start', event => writeFileSync(${JSON.stringify(path.join(scripts, 'last-prompt.json'))}, JSON.stringify(event)))\n  const responses = []`)
    await fs.writeFile(path.join(extensions, 'handoff-faux.ts'), source)
    const created = await f.page.evaluate(({ workspaceId, cwd }) => window.electronAPI.agentCreate({ panelId: 'handoff-owner', workspaceId, cwd, workspaceRoot: cwd, actorDisplayName: 'Handoff Owner', model: { provider: 'faux', model: 'faux-1' } }), { workspaceId, cwd: f.workspace })
    expect(created).toEqual({ ok: true })
    const owner = await f.page.evaluate(async workspaceId => (await window.electronAPI.actorList(workspaceId)).find(actor => actor.displayName === 'Handoff Owner'), workspaceId)
    expect(owner).toBeTruthy()
    const record = await f.create('Handoff', ['--at', 'handoff'])
    const ids: string[] = []
    for (const title of ['Alpha', 'Beta', 'Gamma']) ids.push((await f.add(record.id, title)).id)
    const folder = path.join(f.workspace, 'handoff')
    const configPath = path.join(folder, `${kind}.yaml`)
    const config = parse(await fs.readFile(configPath, 'utf8'))
    config.owner = owner!.id
    config.participants = [...new Set([...config.participants, owner!.id, f.actor.id])]
    await fs.writeFile(configPath, stringify(config))
    await f.showPanel()
    const panel = () => f.page.getByRole('region', { name: kind === 'map' ? 'Map' : 'Board', exact: true })
    async function op(operation: string, args: Record<string, unknown>) {
      return f.page.evaluate(({ kind, workspaceId, operation, args }) => kind === 'map'
        ? window.electronAPI.mapOp({ workspaceId, operation, args } as never)
        : window.electronAPI.boardOp({ workspaceId, operation, args } as never), { kind, workspaceId, operation, args })
    }
    // Mark initial CLI-created content seen through the production human operation.
    const snapshot = await op('changes', { [kind]: record.id }) as { cursor: string }
    await op('seen', { [kind]: record.id, id: snapshot.cursor })
    async function comment(id: string, text: string) {
      const before = (await history()).filter(event => event.action === 'comment-added').length
      await panel().locator(kind === 'map' ? `[data-node-face][data-node-id="${id}"]` : `[data-card-id="${id}"]`).click()
      await panel().getByRole('textbox', { name: 'Comment', exact: true }).fill(text)
      await panel().getByRole('button', { name: 'Post', exact: true }).click()
      await expect.poll(async () => (await history()).filter(event => event.action === 'comment-added').length).toBe(before + 1)
    }
    async function history() { const files = await fs.readdir(path.join(folder, '.history')); return (await Promise.all(files.filter(name => name.endsWith('.jsonl')).map(name => fs.readFile(path.join(folder, '.history', name), 'utf8')))).flatMap(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))) }
    async function apply() {
      if (kind === 'board') {
        for (const id of ids) await runCate(f.page, f.terminal, 'board', 'comment', id, 'Agent reviewed this')
        return
      }
      const ops = ids.map(id => ({ op: 'comment', id, text: 'Agent reviewed this' }))
      const file = path.join(f.workspace, 'reply.json')
      await fs.writeFile(file, JSON.stringify(ops))
      const result = await runInCateTerminal(f.page, f.terminal, `${cate('map', 'apply', '-', '--map', record.id, '--json')} < '${file.replace(/'/g, "'\\''")}'`)
      expect(result.code, result.output).toBe(0)
    }
    async function prompt() { return fs.readFile(path.join(scripts, 'last-prompt.json'), 'utf8').then(text => String(JSON.parse(text).prompt), () => '') }
    return { ...f, prompt, kind, panel, ids, record, op, comment, history, apply }
  } catch (error) { await f.close(); throw error }
}
