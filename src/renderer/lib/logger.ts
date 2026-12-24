// Renderer logger — sends logs to the main process via IPC (electron-log)
import log from 'electron-log/renderer'
import { untaggedError } from '../../shared/i18n/messageError'

/** A rejected IPC call may carry a message-key tag for the screen (tagErrors in
 *  main). Log lines keep the plain English, as they read before channels were tagged. */
export function stripMessageTags<T extends { data: unknown[] }>(message: T): T {
  message.data = message.data.map(untaggedError)
  return message
}

// Absent on the stub logger used under test.
log.hooks?.push(stripMessageTags)

export default log
