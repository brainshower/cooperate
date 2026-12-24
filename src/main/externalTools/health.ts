import { ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import path from 'node:path'
import type { MessageRef } from '../../shared/i18n'
import type { ToolHealth, ToolRecord } from '../../shared/externalTools/types'

export function isLoopback(url: string): boolean {
  const { hostname } = new URL(url)
  return hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname)
}

export function connectionFailure(tool: ToolRecord, error: unknown, starting: boolean): ToolHealth {
  const failure = error as { code?: string | number; name?: string } | undefined
  let reason: MessageRef
  if (failure?.code === ErrorCode.RequestTimeout || failure?.name === 'TimeoutError') {
    reason = { key: 'externalTools:health.timeout' }
  } else if (tool.kind === 'program') {
    const command = path.basename(tool.command ?? '').replace(/\.(?:cmd|exe)$/i, '')
    if (failure?.code === 'ENOENT') {
      reason = ['node', 'npm', 'npx'].includes(command)
        ? { key: 'externalTools:health.missingNode' }
        : { key: 'externalTools:health.missingProgram', params: { command } }
    } else {
      reason = { key: starting ? 'externalTools:health.programExitedAtStart' : 'externalTools:health.programExited' }
    }
  } else if (tool.galleryId === 'figma') {
    reason = { key: 'externalTools:health.figmaClosed' }
  } else if (tool.signIn === 'browser' && (failure?.code === 401 || failure?.code === 403 || failure?.name === 'UnauthorizedError')) {
    return { status: 'needs-sign-in' }
  } else if (failure?.code === 401 || failure?.code === 403) {
    reason = { key: 'externalTools:health.signInRefused' }
  } else {
    reason = { key: tool.url && isLoopback(tool.url)
      ? 'externalTools:health.localAddressUnavailable'
      : 'externalTools:health.addressUnavailable' }
  }
  return { status: 'not-working', reason }
}
