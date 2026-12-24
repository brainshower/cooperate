import type { ToolCallEvent } from '../../../shared/externalTools/types'

export const TOOL_APPEAR_MS = 300
export const TOOL_HOLD_MS = 900
export const TOOL_FADE_MS = 2_500
const BIG_MS = 900
const SMALL_MS = 550
const clip = (value: number) => Math.max(0, Math.min(1, value))

interface Call {
  first: ToolCallEvent
  latest: ToolCallEvent
  start?: ToolCallEvent
}

interface Comet {
  at: number
  duration: number
  big: boolean
}

export interface ToolMotionFrame {
  event: ToolCallEvent
  count: number
  failureAt?: number
  wait?: ToolCallEvent
  working: boolean
  line: number
  opacity: number
  appearance: number
  out?: Comet
  reply?: Comet
  animate: boolean
}

const isFinished = (event: ToolCallEvent) => event.phase === 'end' || event.phase === 'failed'

function timing(call: Call) {
  const outBig = call.first.verbKind !== 'read'
  const outDuration = outBig ? BIG_MS : SMALL_MS
  const returned = isFinished(call.latest) && call.latest.outcome === 'ok'
  const out = call.start && { at: call.start.at, duration: outDuration, big: outBig }
  const reply = returned && out ? { at: Math.max(call.latest.at, out.at + outDuration),
    duration: outBig ? SMALL_MS : BIG_MS, big: !outBig } : undefined
  const complete = isFinished(call.latest) ? Math.max(call.latest.at, out ? out.at + out.duration : -Infinity,
    reply ? reply.at + reply.duration : -Infinity) : Infinity
  return { out, reply, complete }
}

export function toolTrace(events: readonly ToolCallEvent[]) {
  const calls = new Map<string, Call>()
  for (const event of events) {
    let call = calls.get(event.id)
    if (!call) calls.set(event.id, call = { first: event, latest: event })
    if (event.phase === 'start') call.start ??= event
    call.latest = event
  }
  const ordered = [...calls.values()].sort((a, b) => a.first.at - b.first.at)
  let cluster: Call[] = []
  let last = -Infinity
  for (const call of ordered) {
    if (call.first.at >= last + TOOL_HOLD_MS + TOOL_FADE_MS) { cluster = []; last = -Infinity }
    cluster.push(call)
    last = Math.max(last, timing(call).complete)
  }
  return cluster
}

export function toolMotion(trace: ReturnType<typeof toolTrace>, now: number): ToolMotionFrame | undefined {
  const latestCall = trace.at(-1)
  if (!latestCall) return
  const complete = Math.max(...trace.map(call => timing(call).complete))
  const opacity = clip(1 - (now - complete - TOOL_HOLD_MS) / TOOL_FADE_MS)
  if (opacity === 0) return
  const appearance = clip((now - trace[0].first.at) / TOOL_APPEAR_MS)
  const failureAt = trace.findLast(call => call.latest.phase === 'failed')?.latest.at
  const wait = trace.findLast(call => call.latest.phase === 'waiting-question')?.latest
    ?? trace.findLast(call => call.latest.phase === 'waiting-approval')?.latest
  const working = !wait && trace.some(call => call.latest.phase === 'start')
  const timingRows = trace.map(timing)
  const visibleComet = (direction: 'out' | 'reply') => timingRows.map(row => row[direction])
    .find(wave => wave && now >= wave.at && now < wave.at + wave.duration + (wave.big ? 900 : 450))
  const line = Math.max(0, ...timingRows.map(row => row.out ? clip((now - row.out.at) / row.out.duration) : 0))
  const out = visibleComet('out')
  const reply = visibleComet('reply')
  const event = latestCall.latest
  return { event, count: trace.length,
    failureAt, wait, working, line, opacity, appearance, out, reply,
    animate: appearance < 1 || Number.isFinite(complete) || !!out || !!reply }
}
