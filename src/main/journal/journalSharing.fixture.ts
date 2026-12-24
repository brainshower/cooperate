import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'

const [profile, folder, now, offset, sizeCap] = process.argv.slice(2)
const writer = new JournalWriter({
  userData: profile,
  build: { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', pi: '1', os: 'test', computer: 'fixture', role: 'computer' },
  clock: { wall: () => Number(now), offset: () => Number(offset), mono: () => performance.now() },
  onFailure: () => {},
})
const ready = writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder, sizeCapBytes: Number(sizeCap) })
process.on('message', async command => {
  await ready
  if (command === 'status') process.send?.(writer.status)
  if (command === 'record') {
    const recorded = writer.record({ kind: 'ws.close', ws: 'synthetic-workspace' })
    await writer.flush()
    process.send?.(recorded)
  }
  if (command === 'clear') process.send?.(await writer.clear())
  if (command === 'stop') {
    await writer.stop('quit')
    process.send?.(writer.status)
  }
})
