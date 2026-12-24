import type { ServerResponse } from 'node:http'

/** Approval waits can outlast HTTP client idle timeouts. JSON permits whitespace
 * before the final envelope, so the existing reverse bridge can keep it open. */
export async function keepToolReplyOpen<T>(response: ServerResponse, work: (waiting: () => void) => Promise<T>): Promise<T> {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.write(' ')
  const timer = setInterval(() => { if (!response.destroyed) response.write(' ') }, 30_000)
  timer.unref()
  const stop = () => clearInterval(timer)
  response.once('close', stop)
  try {
    return await work(() => {
      if (!response.destroyed) response.write('\t')
    })
  } finally {
    stop()
    response.off('close', stop)
  }
}
