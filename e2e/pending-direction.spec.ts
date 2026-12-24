// Pending direction — your own pending changes (outgoing, to Release) and an agent's (incoming, to Mark seen) look different on Board and Map cards and strips in all four themes, and the two clear independently — Phase 5B.3 (REQ-059)
// Test Plan: map-panel §4.3.10
// Realizes map-panel DGAP-114 and DGAP-115.
// One handoff fixture per surface (fixtures/handoff.ts). The person's comment makes an
// outgoing change; the fixture's `apply` makes the agent's incoming ones. Colours are
// compared with the theme tokens resolved in the panel (muted for outgoing, the panel
// accent for incoming, incoming winning on a card that is both); on the board, outgoing
// and untouched card edges are also pixel-sampled from a screenshot (DGAP-115's
// assignee ×3 → surface ×1 → muted ×2 columns). Screenshots per state and theme are
// written to the test output folder. Each state names what every card and strip should
// show, so a card that loses its direction, or a strip that is missing, fails.

import { test, expect, type Locator, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import { writeFile } from 'node:fs/promises'
import { handoffFixture } from './fixtures/handoff'

type Fixture = Awaited<ReturnType<typeof handoffFixture>>
type Direction = 'outgoing' | 'incoming' | 'both'
type StripDirection = 'outgoing' | 'incoming'
interface Colours { muted: string; accent: string; neutral: string }
/** What the three cards (f.ids[0], [1], [2]) and the strips show at one point of the journey. */
interface PendingState {
  name: string
  marked: { card: number; direction: Direction }[]
  untouched: number[]
  strips: StripDirection[]
}
interface Surface {
  kind: 'map' | 'board'
  id: string
  accent: string
  face: (id: string) => string
  checkFaces: (check: FaceCheck) => Promise<void>
  expectNoStripe: (face: Locator) => Promise<void>
}
interface FaceCheck { f: Fixture; face: (id: string) => Locator; colours: Colours; state: PendingState; theme: string; info: TestInfo; surface: Surface }

const THEMES = ['dark-cold', 'dark-warm', 'clay-light', 'one-light'] as const
/** The stripe colour each direction takes: incoming wins on a card that is both. */
const STRIPE = { outgoing: 'muted', incoming: 'accent', both: 'accent' } as const
/** Each strip: its verbs' colour, its button and that button's fill. */
const STRIP = {
  outgoing: { verb: 'muted', button: 'Release', fill: 'accent', expand: 'Expand outgoing changes', collapse: 'Collapse outgoing changes' },
  incoming: { verb: 'accent', button: 'Mark seen', fill: 'neutral', expand: 'Expand incoming changes', collapse: 'Collapse incoming changes' },
} as const
/** Board card stripes as inset shadows: outgoing is a 1px surface gap then the muted stripe (to 3px); incoming a 2px accent stripe. */
const BOARD_INSETS = { muted: ['1px 0px 0px 0px inset', '3px 0px 0px 0px inset'], accent: ['2px 0px 0px 0px inset'] } as const
/** The board card's left edge, pixel column by column (DGAP-115): assignee ×3 → surface ×1 → muted ×2 when outgoing. */
const BOARD_EDGE = {
  outgoing: ['border', 'border', 'border', 'surface', 'muted', 'muted'],
  untouched: ['border', 'border', 'border', 'surface', 'surface', 'surface'],
} as const

/** The person's own comment on the first card. */
const OUTGOING: PendingState = { name: 'outgoing', marked: [{ card: 0, direction: 'outgoing' }], untouched: [1, 2], strips: ['outgoing'] }
/** The agent then commented on all three cards. */
const BOTH_AND_INCOMING: PendingState = {
  name: 'both-and-incoming',
  marked: [{ card: 0, direction: 'both' }, { card: 1, direction: 'incoming' }, { card: 2, direction: 'incoming' }],
  untouched: [],
  strips: ['outgoing', 'incoming'],
}
/** After Release, another own comment and Mark seen: only the person's change is left. */
const SEEN_LEAVES_OUTGOING: PendingState = { name: 'seen-leaves-outgoing', marked: [{ card: 0, direction: 'outgoing' }], untouched: [1, 2], strips: ['outgoing'] }

async function checkMapFaces({ face, f, colours, state, surface }: FaceCheck) {
  for (const { card, direction } of state.marked) {
    const node = face(f.ids[card])
    await expect(node).toHaveAttribute('data-handoff-direction', direction)
    const style = await node.evaluate(el => ({ border: getComputedStyle(el).borderLeftColor, width: getComputedStyle(el).borderLeftWidth }))
    expect(style.border, `card ${card} (${direction}) stripe colour`).toBe(colours[STRIPE[direction]])
    expect(style.width, `card ${card} (${direction}) stripe width`).toBe('2px')
  }
  for (const card of state.untouched) await surface.expectNoStripe(face(f.ids[card]))
}

async function checkBoardFaces({ face, f, colours, state, theme, info, surface }: FaceCheck) {
  for (const { card, direction } of state.marked) {
    const node = face(f.ids[card])
    await expect(node).toHaveAttribute('data-handoff-direction', direction)
    const shadow = await node.evaluate(el => getComputedStyle(el).boxShadow)
    expect(shadow, `card ${card} (${direction}) stripe colour`).toContain(colours[STRIPE[direction]])
    for (const inset of BOARD_INSETS[STRIPE[direction]]) expect(shadow, `card ${card} (${direction}) stripe`).toContain(inset)
  }
  for (const card of state.untouched) await surface.expectNoStripe(face(f.ids[card]))
  // Sample actual pixels away from rounded corners and text on outgoing and untouched cards.
  const sampled = [
    ...state.marked.filter(({ direction }) => direction === 'outgoing').map(({ card }) => ({ card, edge: 'outgoing' as const })),
    ...state.untouched.map(card => ({ card, edge: 'untouched' as const })),
  ]
  for (const { card, edge } of sampled) {
    const node = face(f.ids[card])
    const expected = await node.evaluate(el => {
      const style = getComputedStyle(el)
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d')!
      const rgb = (colour: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3) }
      const probe = document.createElement('span'); probe.style.color = 'var(--text-muted)'; el.append(probe)
      const muted = rgb(getComputedStyle(probe).color); probe.remove()
      return { border: rgb(style.borderLeftColor), surface: rgb(style.backgroundColor), muted }
    })
    await expect(node).toHaveCSS('border-left-width', '3px')
    // Rasterize at 4× and sample each CSS column's interior. Linux Skia blends
    // boundary pixels at 1×; interior samples retain the exact 3/1/2px stripe
    // geometry and the one-channel rounding bound without sampling that blend.
    const cdp = await f.page.context().newCDPSession(f.page)
    const bounds = (await node.boundingBox())!
    // CDP clip.scale multiplies the display's native scale. Normalize to four
    // raster pixels per CSS pixel on both standard and Retina/HiDPI displays.
    const clip = { ...bounds, width: Math.floor(bounds.width), height: Math.floor(bounds.height) }
    const metrics = await cdp.send('Page.getLayoutMetrics')
    const deviceScale = metrics.contentSize.width / metrics.cssContentSize.width
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...clip, scale: 4 / deviceScale } })
    await cdp.detach()
    const capture = Buffer.from(shot.data, 'base64')
    await writeFile(info.outputPath(`${state.name}-${theme}-${f.ids[card]}-edge.png`), capture)
    const { data, info: pixels } = await sharp(capture).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(pixels.width, 'the capture must rasterize at four device pixels per CSS pixel').toBe(clip.width * 4)
    const row = Math.floor(pixels.height / 2)
    for (const [x, part] of BOARD_EDGE[edge].entries()) {
      const offset = (row * pixels.width + x * 4 + 2) * pixels.channels
      // Chromium's colour-mix rasterization can round one channel differently from canvas.
      for (const [channel, value] of expected[part].entries()) {
        expect(Math.abs(data[offset + channel] - value), `${theme} card ${card} ${edge} pixel column ${x} (${part}) channel ${channel}`).toBeLessThanOrEqual(1)
      }
    }
  }
}

const SURFACES: Surface[] = [
  {
    kind: 'map', id: 'T-E-5B.3.09', accent: '--panel-map',
    face: id => `[data-node-face][data-node-id="${id}"]`,
    checkFaces: checkMapFaces,
    expectNoStripe: async face => {
      await expect(face).not.toHaveAttribute('data-handoff-direction')
      expect(await face.evaluate(el => getComputedStyle(el).borderLeftWidth)).toBe('1px')
    },
  },
  {
    kind: 'board', id: 'T-E-5B.3.10', accent: '--panel-kanban',
    face: id => `[data-card-id="${id}"]`,
    checkFaces: checkBoardFaces,
    expectNoStripe: async face => {
      await expect(face).not.toHaveAttribute('data-handoff-direction')
      expect(await face.evaluate(el => getComputedStyle(el).boxShadow)).not.toContain('inset')
    },
  },
]

/** In each theme: the card stripes and the open strips' verbs and buttons take the direction's colour. */
async function checkColours(f: Fixture, surface: Surface, info: TestInfo, state: PendingState) {
  const panel = f.panel()
  const face = (id: string) => panel.locator(surface.face(id))
  const strip = (direction: StripDirection) => panel.locator(`[data-pending-strip="${direction}"]`)

  await test.step(`${state.name}: the strips are shown, and their breakdowns open`, async () => {
    for (const direction of (['outgoing', 'incoming'] as const).filter(d => !state.strips.includes(d))) await expect(strip(direction)).toHaveCount(0)
    for (const direction of state.strips) {
      // A strip's breakdown starts collapsed (T-U-5B.3.20).
      const expand = strip(direction).getByRole('button', { name: STRIP[direction].expand, exact: true })
      await expect(expand).toHaveAttribute('aria-expanded', 'false')
      await expand.click()
      await expect(strip(direction).locator('[data-pending-breakdown]')).toBeVisible()
    }
  }, { box: true })

  for (const theme of THEMES) await test.step(`${state.name}: colours in ${theme}`, async () => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const colours: Colours = await panel.evaluate((el, accent) => {
      const resolve = (token: string) => {
        const probe = document.createElement('span'); probe.style.color = `var(${token})`; el.append(probe)
        const value = getComputedStyle(probe).color; probe.remove(); return value
      }
      return { muted: resolve('--text-muted'), accent: resolve(accent), neutral: resolve('--surface-4') }
    }, surface.accent)
    expect(colours.muted).not.toBe(colours.accent)
    await surface.checkFaces({ f, face, colours, state, theme, info, surface })
    for (const direction of state.strips) {
      // The verb is the second span of a breakdown row (PendingStrip.tsx); it has no role.
      const verb = strip(direction).locator('[data-pending-verb] > span:nth-child(2)').first()
      expect(await verb.evaluate(el => getComputedStyle(el).color), `${direction} verb colour`).toBe(colours[STRIP[direction].verb])
      const button = strip(direction).getByRole('button', { name: STRIP[direction].button, exact: true })
      expect(await button.evaluate(el => getComputedStyle(el).backgroundColor), `${STRIP[direction].button} fill`).toBe(colours[STRIP[direction].fill])
    }
    await panel.screenshot({ path: info.outputPath(`${state.name}-${theme}.png`) })
  }, { box: true })

  await test.step(`${state.name}: the breakdowns close again`, async () => {
    for (const direction of state.strips) {
      await strip(direction).getByRole('button', { name: STRIP[direction].collapse, exact: true }).click()
      await expect(strip(direction).locator('[data-pending-breakdown]')).toHaveCount(0)
    }
  }, { box: true })
}

let current: Fixture | undefined

test.afterEach(async () => { await current?.close(); current = undefined })

// One test per surface, each with its own case ID from SURFACES. Playwright requires an
// object fixture pattern even when no fixtures are used.
// eslint-disable-next-line no-empty-pattern, e2e/case-id -- the title starts with the surface's case ID (T-E-5B.3.09 map, T-E-5B.3.10 board), taken from SURFACES
for (const surface of SURFACES) test(`${surface.id} ${surface.kind}: your pending changes are muted and an agent's are the accent in four themes, and Release and Mark seen each clear only their own`, async ({}, info) => {
  test.setTimeout(240000)
  const f = current = await handoffFixture(surface.kind)
  const panel = f.panel()
  const face = (id: string) => panel.locator(surface.face(id))
  const outgoing = panel.locator('[data-pending-strip="outgoing"]')
  const incoming = panel.locator('[data-pending-strip="incoming"]')
  async function release() {
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await panel.getByRole('textbox', { name: 'Release note' }).press('Enter')
    await expect(outgoing).toHaveCount(0)
  }

  await test.step('the person\'s own comment marks the card outgoing', async () => {
    await f.comment(f.ids[0], 'My pending change')
    await expect(face(f.ids[0])).toHaveAttribute('data-handoff-direction', 'outgoing')
    await expect(outgoing).toBeVisible()
    await expect(incoming).toHaveCount(0)
    await checkColours(f, surface, info, OUTGOING)
  })

  await test.step('agent changes make that card both and the others incoming', async () => {
    await f.apply(); await f.showPanel()
    await expect(face(f.ids[0])).toHaveAttribute('data-handoff-direction', 'both')
    await expect(face(f.ids[1])).toHaveAttribute('data-handoff-direction', 'incoming')
    await expect(face(f.ids[2])).toHaveAttribute('data-handoff-direction', 'incoming')
    await expect(outgoing).toBeVisible()
    await expect(incoming).toBeVisible()
    await checkColours(f, surface, info, BOTH_AND_INCOMING)
  })

  await test.step('Release clears only the outgoing direction', async () => {
    await release()
    await expect(face(f.ids[0])).toHaveAttribute('data-handoff-direction', 'incoming')
    await expect(incoming).toBeVisible()
  })

  await test.step('Mark seen clears only the incoming direction', async () => {
    await f.comment(f.ids[0], 'Another own change')
    await expect(face(f.ids[0])).toHaveAttribute('data-handoff-direction', 'both')
    await incoming.getByRole('button', { name: 'Mark seen', exact: true }).click()
    await expect(incoming).toHaveCount(0)
    await expect(face(f.ids[0])).toHaveAttribute('data-handoff-direction', 'outgoing')
    await expect(outgoing).toBeVisible()
    await checkColours(f, surface, info, SEEN_LEAVES_OUTGOING)
  })

  await test.step('a second Release leaves the card with no stripe', async () => {
    await release()
    await expect(face(f.ids[0])).not.toHaveAttribute('data-handoff-accent')
    await surface.expectNoStripe(face(f.ids[0]))
  })
})
