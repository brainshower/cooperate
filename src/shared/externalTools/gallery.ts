import type { AppKey } from '../i18n'
import type { ActionSetting, ToolRecord } from './types'

export interface GalleryEntry {
  id: string
  name: AppKey
  cardLine: AppKey
  icon: 'google' | 'figma' | 'linear' | 'github' | 'notion' | 'atlassian'
  kind: 'web'
  url?: string
  signIn: ToolRecord['signIn']
  oauth?: { clientId?: string; scopes?: string[] }
  setup?: 'google-workspace'
  preview?: boolean
  docsUrl: string
  needsLine?: AppKey
  settingOverrides?: Record<string, ActionSetting>
}

export const GITHUB_CLIENT_ID = 'GITHUB_OAUTH_CLIENT_ID_PENDING'
export const GOOGLE_SETUP_DOCS = 'https://developers.google.com/workspace/guides/configure-mcp-servers'
export const FIGMA_DOCS = 'https://help.figma.com/hc/en-us/articles/39888629089175-Codex-and-Figma-Set-up-the-MCP-server'

export const GALLERY: readonly GalleryEntry[] = [
  {
    id: 'google-workspace', name: 'externalTools:gallery.google.name', cardLine: 'externalTools:gallery.google.line',
    icon: 'google', kind: 'web', signIn: 'browser', setup: 'google-workspace', preview: true, docsUrl: GOOGLE_SETUP_DOCS,
  },
  {
    id: 'figma', name: 'externalTools:gallery.figma.name', cardLine: 'externalTools:gallery.figma.line',
    icon: 'figma', kind: 'web', url: 'http://127.0.0.1:3845/mcp', signIn: 'none',
    needsLine: 'externalTools:gallery.figma.needs', docsUrl: FIGMA_DOCS,
  },
  {
    id: 'linear', name: 'externalTools:gallery.linear.name', cardLine: 'externalTools:gallery.linear.line',
    icon: 'linear', kind: 'web', url: 'https://mcp.linear.app/mcp', signIn: 'browser', docsUrl: 'https://linear.app/docs/mcp',
  },
  {
    id: 'github', name: 'externalTools:gallery.github.name', cardLine: 'externalTools:gallery.github.line',
    icon: 'github', kind: 'web', url: 'https://api.githubcopilot.com/mcp/', signIn: 'browser',
    oauth: { clientId: GITHUB_CLIENT_ID }, docsUrl: 'https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md',
  },
  {
    id: 'notion', name: 'externalTools:gallery.notion.name', cardLine: 'externalTools:gallery.notion.line',
    icon: 'notion', kind: 'web', url: 'https://mcp.notion.com/mcp', signIn: 'browser',
    docsUrl: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
  },
  {
    id: 'atlassian', name: 'externalTools:gallery.atlassian.name', cardLine: 'externalTools:gallery.atlassian.line',
    icon: 'atlassian', kind: 'web', url: 'https://mcp.atlassian.com/v2/mcp?tools=all', signIn: 'browser',
    docsUrl: 'https://developer.atlassian.com/cloud/rovo-mcp/guides/getting-started/',
  },
]

export const GOOGLE_SERVICES = {
  gmail: {
    name: 'externalTools:google.gmail',
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    scopes: ['gmail.readonly', 'gmail.compose', 'gmail.modify'],
  },
  'google-calendar': {
    name: 'externalTools:google.calendar',
    url: 'https://calendarmcp.googleapis.com/mcp/v1',
    scopes: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events'],
  },
  'google-drive': {
    name: 'externalTools:google.drive',
    url: 'https://drivemcp.googleapis.com/mcp/v1',
    scopes: ['drive.readonly', 'drive.file'],
  },
} as const satisfies Record<string, { name: AppKey; url: string; scopes: readonly string[] }>

export type GoogleServiceId = keyof typeof GOOGLE_SERVICES
