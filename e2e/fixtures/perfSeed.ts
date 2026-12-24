import type { Page } from 'playwright'
const COLORS = ['#e5484d', '#30a46c', '#0091ff', '#f5a623', '#8e4ec6']

/** createTerminal returns the panel id when the node registers late; resolve the node id. */
async function nodeIdFor(page: Page, hint: string): Promise<string> {
  const handle = await page.waitForFunction(
    (h) => window.__cateE2E!.nodes().find((x) => x.id === h || x.panelId === h)?.id ?? null,
    hint,
    { timeout: 15_000 },
  )
  return handle.jsonValue() as Promise<string>
}

export async function seedTerminals(page: Page, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const col = i % 3
    const row = Math.floor(i / 3)
    const id = await nodeIdFor(page, await page.evaluate(
      (p) => window.__cateE2E!.createTerminal(p),
      { x: 80 + col * 260, y: 80 + row * 220 },
    ))
    ids.push(id)
    await page.waitForSelector(`[data-node-id="${id}"]`, { timeout: 5000 })
  }
  await page.waitForTimeout(400)
  return ids
}

export async function seedToTotal(page: Page, total: number): Promise<void> {
  let have = await page.evaluate(() => window.__cateE2E!.nodes().length)
  while (have < total) {
    const i = have
    const col = i % 4
    const row = Math.floor(i / 4)
    const id = await nodeIdFor(page, await page.evaluate(
      (p) => window.__cateE2E!.createTerminal(p),
      { x: 60 + col * 300, y: 60 + row * 240 },
    ))
    await page.waitForSelector(`[data-node-id="${id}"]`, { timeout: 5000 })
    have++
  }
  await page.waitForTimeout(500)
}

export async function seedWorktreeWorld(
  page: Page,
  count: number,
  groups: number,
  spread: boolean,
): Promise<void> {
  const step = spread ? { x: 900, y: 760 } : { x: 200, y: 170 }
  const cols = spread ? 3 : 4
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const id = await page.evaluate(
      (p) => window.__cateE2E!.createTerminal(p),
      { x: 60 + col * step.x, y: 60 + row * step.y },
    )
    ids.push(id)
    await page.waitForSelector(`[data-node-id="${id}"]`, { timeout: 5000 })
  }

  const worktrees = await page.evaluate(
    (specs) => window.__cateE2E!.seedWorktrees(specs),
    Array.from({ length: groups }, (_, i) => ({ color: COLORS[i % COLORS.length], label: `wt-${i}` })),
  )
  // Tag each terminal into a worktree round-robin (index 0 = primary).
  for (let i = 0; i < ids.length; i++) {
    await page.evaluate(
      ({ nodeId, wtId }) => window.__cateE2E!.tagNodeWorktree(nodeId, wtId),
      { nodeId: ids[i], wtId: worktrees[i % worktrees.length].id },
    )
  }
  // Wait for CanvasNode to publish the tags so membership forms 2+ groups.
  await page.waitForFunction(
    () => window.__cateE2E!.worktreeDebug().distinctGroups >= 2,
    undefined,
    { timeout: 5000 },
  )
  await page.waitForTimeout(300)
}
