import { expect, it, test } from 'vitest'
import { createWorkerPlacement } from './workerPlacement'
import type { CanvasNodeState } from '../../shared/types'
import { ARTIFACT_DEFAULT_SIZE } from '../../shared/artifacts'
const node = (id: string, x: number, y: number) => ({ id, origin: { x, y }, size: { width: 100, height: 100 } } as CanvasNodeState)
test('places a batch rightward, then chooses a downward column if right is blocked', () => {
  const place = createWorkerPlacement(); const parent = node('p', 0, 0); const nodes = { p: parent }
  expect(place(nodes, parent, { width: 100, height: 100 }, { id: 'batch', index: 0 })).toStrictEqual({ x: 140, y: 0 })
  const sibling = node('s', 140, 0)
  expect(place({ ...nodes, s: sibling }, parent, sibling.size, { id: 'batch', index: 1 })).toStrictEqual({ x: 280, y: 0 })
  const blocked = createWorkerPlacement()
  expect(blocked({ ...nodes, s: sibling }, parent, sibling.size, { id: 'column', index: 0 })).toStrictEqual({ x: 0, y: 140 })
  expect(blocked({ ...nodes, s: sibling, first: node('first', 0, 140) }, parent, sibling.size, { id: 'column', index: 1 })).toStrictEqual({ x: 0, y: 280 })
})
test('T-U-061 T-U-062 uses nearest-free fallback without overlaps and continues after an obstacle', () => {
  const place = createWorkerPlacement(); const parent = node('p', 0, 0)
  const nodes = { p: parent, r: node('r', 140, 0), b: node('b', 0, 140) }
  const point = place(nodes, parent, parent.size, { id: 'b', index: 0 })
  for (const n of Object.values(nodes)) expect(point.x + 100 <= n.origin.x || n.origin.x + 100 <= point.x || point.y + 100 <= n.origin.y || n.origin.y + 100 <= point.y).toBe(true)
  place({ p: parent }, parent, parent.size, { id: 'row', index: 0 })
  expect(place({ p: parent, obstacle: node('o', 280, 0) }, parent, parent.size, { id: 'row', index: 1 }, () => ({ x: 420, y: 0 }))).toStrictEqual({ x: 420, y: 0 })
  expect(place({ p: parent }, parent, parent.size, { id: 'row', index: 2 })).toStrictEqual({ x: 560, y: 0 })
})

// Artifacts REQ-008.1: the viewer opens right of the chat, or below it when there
// is no room to the right. besideOrigin.ts hands the chat's node to this placement
// as the parent, with a one-panel batch at the artifact's size.
const sized = (id: string, x: number, y: number, width: number, height: number) => ({ id, origin: { x, y }, size: { width, height } } as CanvasNodeState)
const overlaps = (a: { origin: { x: number; y: number }; size: { width: number; height: number } }, b: typeof a) =>
  a.origin.x < b.origin.x + b.size.width && b.origin.x < a.origin.x + a.size.width && a.origin.y < b.origin.y + b.size.height && b.origin.y < a.origin.y + a.size.height
const artifactAt = (origin: { x: number; y: number }) => ({ origin, size: { ...ARTIFACT_DEFAULT_SIZE } })

test('T-U-020 an artifact opens to the right of the chat when that place is free', () => {
  const chat = sized('chat', 100, 100, 480, 600)
  const point = createWorkerPlacement()({ chat }, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:1', index: 0 })
  expect(point).toStrictEqual({ x: 620, y: 100 })
})

test('T-U-020 with a panel directly to the right of the chat, the artifact opens below the chat without overlapping', () => {
  const chat = sized('chat', 100, 100, 480, 600)
  const right = sized('right', 620, 100, 500, 400)
  const nodes = { chat, right }
  const point = createWorkerPlacement()(nodes, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:1', index: 0 })
  expect(point).toStrictEqual({ x: 100, y: 740 })
  for (const node of Object.values(nodes)) expect(overlaps(artifactAt(point), node), node.id).toBe(false)
})

test('T-U-020 a panel that only partly covers the place to the right still sends the artifact below', () => {
  const chat = sized('chat', 100, 100, 480, 600)
  // Starts far to the right and lower down, but the artifact's 720 × 640 would reach it.
  const partly = sized('partly', 1200, 500, 300, 300)
  const point = createWorkerPlacement()({ chat, partly }, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:1', index: 0 })
  expect(point).toStrictEqual({ x: 100, y: 740 })
})

test('T-U-020 with no room to the right or below, the artifact takes the nearest free place and overlaps nothing', () => {
  const chat = sized('chat', 100, 100, 480, 600)
  const nodes = { chat, right: sized('right', 620, 100, 500, 400), below: sized('below', 100, 740, 480, 300) }
  const point = createWorkerPlacement()(nodes, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:1', index: 0 })
  for (const node of Object.values(nodes)) expect(overlaps(artifactAt(point), node), node.id).toBe(false)
})

test('T-U-020 a second artifact from the same chat does not cover the first', () => {
  const chat = sized('chat', 100, 100, 480, 600)
  const place = createWorkerPlacement()
  const first = place({ chat }, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:1', index: 0 })
  const firstNode = sized('first', first.x, first.y, ARTIFACT_DEFAULT_SIZE.width, ARTIFACT_DEFAULT_SIZE.height)
  // Each open is its own one-panel batch, as besideOrigin.ts makes them.
  const second = place({ chat, first: firstNode }, chat, { ...ARTIFACT_DEFAULT_SIZE }, { id: 'beside:chat:2', index: 0 })
  expect(overlaps(artifactAt(second), firstNode)).toBe(false)
  expect(overlaps(artifactAt(second), chat)).toBe(false)
})
