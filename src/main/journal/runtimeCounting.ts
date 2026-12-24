// A workspace runtime's answers, counted (REQ-073 AC1): every request by method, and a file read or
// write also by kind of file (fileKinds.ts), with the bytes read (the answer's size) or written
// (the request's data, estimated). Never the path.
import { fileKindOf } from './fileKinds'
import { estimateBytes } from './ipcCounting'
import type { WorkCounters } from './workCounters'

const FILE_CALL = /^file\.(read|write)/

export function countRuntimeAnswer(counters: Pick<WorkCounters, 'on' | 'runtime' | 'file'>, method: string, params: unknown[], ms: number, bytes: number): void {
  if (!counters.on) return
  counters.runtime(method, bytes, ms)
  const call = FILE_CALL.exec(method)
  if (!call) return
  const kind = fileKindOf(params[0])
  if (call[1] === 'write') counters.file('write', kind, estimateBytes(params, 1), ms)
  else counters.file('read', kind, bytes, ms)
}
