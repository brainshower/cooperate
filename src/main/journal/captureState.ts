import path from 'node:path'
import type { CaptureStatisticsData } from '../../shared/optimizationCapture'
import { readOptional, RUN_PATTERN, writeAtomically } from './journalFiles'

export interface CapturePause {
  from: string
  missed: number
}

export interface CaptureState {
  folderKey?: string
  collected?: CaptureStatisticsData
  pause?: CapturePause
  lastCleanup?: { at: string; days: number; bytes: number }
  // Runs ended (quit, capture off or a new folder) while the folder was
  // unavailable, so they could not write `run.end`. They are not crashes.
  unendedRuns?: string[]
}

export class CaptureStateFile {
  private readonly file: string
  constructor(userData: string) {
    this.file = path.join(userData, 'optimization-capture-state.json')
  }

  async read(): Promise<CaptureState> {
    const text = await readOptional(this.file)
    if (!text) return {}
    try {
      const parsed = JSON.parse(text) as CaptureState
      const state: CaptureState = {}
      if (typeof parsed.folderKey === 'string' && /^[0-9a-f]{64}$/.test(parsed.folderKey)) state.folderKey = parsed.folderKey
      if (typeof parsed.collected?.at === 'string' && Array.isArray(parsed.collected.days)) state.collected = parsed.collected
      if (typeof parsed.pause?.from === 'string' && Number.isSafeInteger(parsed.pause.missed)) state.pause = parsed.pause
      if (typeof parsed.lastCleanup?.at === 'string' && Number.isSafeInteger(parsed.lastCleanup.days) &&
          Number.isSafeInteger(parsed.lastCleanup.bytes)) state.lastCleanup = parsed.lastCleanup
      if (Array.isArray(parsed.unendedRuns)) {
        const runs = parsed.unendedRuns.filter(run => typeof run === 'string' && RUN_PATTERN.test(run))
        if (runs.length) state.unendedRuns = runs
      }
      return state
    } catch {
      return {}
    }
  }

  write(state: CaptureState): Promise<void> {
    return writeAtomically(this.file, JSON.stringify(state) + '\n')
  }
}
