import { getSetting } from '../settingsFile'

// The flag key works, and its menu accelerator is present, when this computer's capture or the
// joined server's capture is on (REQ-037 AC10). Main hears the server's setting from the
// window's own reads of it: each window reads its front workspace's server capture about every
// 1.5 s while that workspace is joined and reachable (`FlagNoteBoxHost`). A read that says "on"
// holds for SERVED_CAPTURE_FRESH_MS, so a window that moves to a workspace of this computer, or
// whose server goes away, stops counting as "on" soon after, the way the window itself does.

export const SERVED_CAPTURE_FRESH_MS = 4_000

const servedOn = new Map<number, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of [...listeners]) listener()
}

function servedCaptureEnabled(overview: unknown): boolean {
  const settings = overview && typeof overview === 'object' ? (overview as { settings?: unknown }).settings : undefined
  return Boolean(settings && typeof settings === 'object' && (settings as { enabled?: unknown }).enabled === true)
}

/** Records what a window's renderer (`rendererId`, its webContents id) just read of its front
 *  workspace's server capture; null or a failed read counts as off. */
export function noteServedCaptureRead(rendererId: number, overview: unknown): void {
  const held = servedOn.get(rendererId)
  if (held) clearTimeout(held)
  if (!servedCaptureEnabled(overview)) {
    if (servedOn.delete(rendererId)) changed()
    return
  }
  const timer = setTimeout(() => {
    if (servedOn.get(rendererId) !== timer) return
    servedOn.delete(rendererId)
    changed()
  }, SERVED_CAPTURE_FRESH_MS)
  timer.unref?.()
  servedOn.set(rendererId, timer)
  if (!held) changed()
}

/** Runs a window's served capture call and, when it is the plain `get` (the overview, not a
 *  flag reference lookup), records what it said; a failed or missing answer counts as off. */
export async function servedCaptureCall(rendererId: number, method: string, args: unknown[], call: () => Promise<unknown>): Promise<unknown> {
  const overview = method === 'get' && args.length === 0
  try {
    const result = await call()
    if (overview) noteServedCaptureRead(rendererId, result)
    return result
  } catch (error) {
    if (overview) noteServedCaptureRead(rendererId, null)
    throw error
  }
}

export function servedCaptureOn(rendererId: number | undefined): boolean {
  return rendererId !== undefined && servedOn.has(rendererId)
}

/** Whether the flag key is live for a window: this computer's capture, or its joined server's. */
export function flagKeyEnabled(rendererId: number | undefined): boolean {
  return getSetting('optimizationCapture')?.enabled === true || servedCaptureOn(rendererId)
}

/** Called whenever a window's served capture turns on or off. */
export function onServedCaptureChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Forgets every window's read; listeners stay subscribed. */
export function resetServedFlagKeyForTests(): void {
  for (const timer of servedOn.values()) clearTimeout(timer)
  servedOn.clear()
}
