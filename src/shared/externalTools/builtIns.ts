import type { AppKey } from '../i18n'

export const BUILT_IN_TOOLS = [
  { id: 'brave', name: 'externalTools:builtIn.brave', summary: 'externalTools:builtIn.braveSummary' },
  { id: 'firecrawl', name: 'externalTools:builtIn.firecrawl', summary: 'externalTools:builtIn.firecrawlSummary' },
] as const satisfies readonly { id: string; name: AppKey; summary: AppKey }[]
