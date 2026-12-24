import { randomBytes } from 'node:crypto'

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const MAX_TIMESTAMP = 0xffffffffffff

function encodeId(time: number, entropy: bigint): string {
  let bits = BigInt(Math.max(0, Math.min(MAX_TIMESTAMP, Math.trunc(time)))) << 80n | entropy
  let value = ''
  for (let i = 0; i < 26; i++) {
    value = BASE32[Number(bits & 31n)] + value
    bits >>= 5n
  }
  return value
}

export function localJournalDay(wallTime: number, offset: number): string {
  return new Date(wallTime + offset * 60_000).toISOString().slice(0, 10)
}

export interface JournalClock {
  wall(): number
  mono(): number
  offset(wallTime: number): number
}

export const systemJournalClock: JournalClock = {
  wall: Date.now,
  mono: () => performance.now(),
  offset: time => -new Date(time).getTimezoneOffset()
}

export interface JournalStamp {
  id: string
  ts: string
  run: string
  seq: number
  mono: number
}

export class JournalTimeline {
  readonly run: string
  readonly span: string
  readonly offset: number
  readonly day: string
  private readonly startedMono: number
  private readonly entropy = BigInt('0x' + randomBytes(8).toString('hex')) << 16n
  private lastIdTime: number
  private seq = 0

  constructor(private readonly clock: JournalClock = systemJournalClock) {
    const start = clock.wall()
    this.startedMono = clock.mono()
    this.lastIdTime = start
    this.offset = clock.offset(start)
    this.day = localJournalDay(start, this.offset)
    const id = encodeId(start, this.entropy)
    this.run = 'run_' + id
    this.span = 'spn_' + id
  }

  elapsed(): number {
    return Math.max(0, this.clock.mono() - this.startedMono)
  }

  stamp(): JournalStamp {
    const wall = this.clock.wall()
    const seq = ++this.seq
    this.lastIdTime = Math.max(wall, this.lastIdTime)
    const id = encodeId(this.lastIdTime, this.entropy + BigInt(seq))
    return {
      id: 'evt_' + id,
      ts: new Date(wall).toISOString(),
      run: this.run,
      seq,
      mono: this.elapsed()
    }
  }
}
