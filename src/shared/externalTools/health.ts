import { FIGMA_DOCS } from './gallery'
import type { AppKey } from '../i18n'
import type { ToolHealth } from './types'

export const toolStatusLabels = {
  connected: 'externalTools:health.connected',
  connecting: 'externalTools:health.connecting',
  'needs-sign-in': 'externalTools:health.needsSignIn',
  'needs-key': 'externalTools:health.needsKey',
  'not-working': 'externalTools:health.notWorking',
  'not-tried': 'externalTools:health.notTried',
  off: 'externalTools:health.off',
} as const satisfies Record<ToolHealth['status'], AppKey>

const fixes = {
  'needs-sign-in': 'externalTools:health.signIn',
  'needs-key': 'externalTools:health.addKey',
  'not-working': 'externalTools:health.howToFix',
  'not-tried': 'externalTools:detail.test',
} as const

export function toolHealthFix(health: ToolHealth) {
  switch (health.status) {
    case 'needs-sign-in':
    case 'needs-key':
    case 'not-working':
    case 'not-tried':
      return fixes[health.status]
  }
}

export const toolHealthDocs = {
  'externalTools:health.missingNode': 'https://nodejs.org/en/download',
  'externalTools:health.figmaClosed': FIGMA_DOCS,
} as const

export function toolHealthLink(health: ToolHealth): string | undefined {
  const key = health.reason?.key
  if (key && Object.hasOwn(toolHealthDocs, key)) return toolHealthDocs[key as keyof typeof toolHealthDocs]
}
