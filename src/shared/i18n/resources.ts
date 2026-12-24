import workspaceConfig from './locales/en/workspaceConfig.json'
import agent from './locales/en/agent.json'
import boards from './locales/en/boards.json'
import canvas from './locales/en/canvas.json'
import chat from './locales/en/chat.json'
import common from './locales/en/common.json'
import context from './locales/en/context.json'
import dialogs from './locales/en/dialogs.json'
import externalTools from './locales/en/externalTools.json'
import extensions from './locales/en/extensions.json'
import main from './locales/en/main.json'
import overview from './locales/en/overview.json'
import panels from './locales/en/panels.json'
import settings from './locales/en/settings.json'
import voice from './locales/en/voice.json'
import workspace from './locales/en/workspace.json'
import engines from './locales/en/engines.json'
import officeFiles from './locales/en/officeFiles.json'
import sources from './locales/en/sources.json'
import extensionChecks from './locales/en/extensionChecks.json'
import server from './locales/en/server.json'

export const defaultNS = 'common'

/** English is the only language. Resources are bundled, never loaded from disk. */
export const resources = {
  en: { workspaceConfig, agent, boards, canvas, chat, common, context, dialogs, extensions, externalTools, main, overview, panels, settings, voice, workspace, engines, officeFiles, sources, extensionChecks, server },
} as const

/** Every namespace, default first, so `t` accepts `ns:key` for all of them. */
export const namespaces = ['common', 'workspaceConfig', 'agent', 'boards', 'canvas', 'chat', 'context', 'dialogs', 'extensions', 'externalTools', 'main', 'overview', 'panels', 'settings', 'voice', 'workspace', 'engines', 'officeFiles', 'sources', 'extensionChecks', 'server'] as const
