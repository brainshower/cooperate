import { BUILTIN_API_KEY_PROVIDERS } from '../../../shared/connectionProviders'
import type { AppKey } from '../../../shared/i18n'
import type { SettingEntry } from './types'
export const globalConnections = [
  {
    screen: 'global',
    section: 'connections',
    kind: 'group',
    anchor: 'custom-endpoints',
    group: 'ai-models',
    labelKey: 'settings:connections.endpoint.title',
    descriptionKey: 'settings:connections.endpoint.purpose',
  },
  ...BUILTIN_API_KEY_PROVIDERS.map((provider) => ({
    screen: 'global' as const,
    section: 'connections' as const,
    kind: 'row' as const,
    anchor: provider.id,
    group: 'ai-models',
    labelKey: `settings:connections.providerNames.${provider.id}` as AppKey,
    // The Groq key also powers voice, so its row is found by a "voice" search too.
    descriptionKey: (provider.id === 'groq'
      ? 'settings:connections.groqPurpose'
      : 'settings:connections.payPerUse') as AppKey,
  })),
  ...(['openai-codex', 'github-copilot'] as const).map((id) => ({
    screen: 'global' as const,
    section: 'connections' as const,
    kind: 'row' as const,
    anchor: `${id}-subscription`,
    group: 'ai-models',
    labelKey: `settings:connections.providerNames.${id}` as AppKey,
    descriptionKey: 'settings:connections.aiPurpose' as const,
  })),

  {
    screen: 'global',
    section: 'connections',
    kind: 'row',
    anchor: 'github-token',
    group: 'github',
    labelKey: 'settings:connections.githubToken',
    descriptionKey: 'settings:connections.githubSavedPurpose',
  },

  {
    screen: 'global',
    section: 'connections',
    kind: 'row',
    anchor: 'deepgram',
    group: 'voice',
    labelKey: 'settings:connections.deepgramLabel',
    keywordsKey: 'settings:connections.deepgramKeywords',
    descriptionKey: 'settings:connections.deepgramPurpose',
  },
  {
    screen: 'global',
    section: 'connections',
    kind: 'row',
    anchor: 'speech-model-servers',
    group: 'voice',
    labelKey: 'settings:connections.modelServers',
    keywordsKey: 'settings:connections.modelServersKeywords',
    descriptionKey: 'settings:connections.modelServersHelp',
  },
  {
    screen: 'global',
    section: 'connections',
    kind: 'group',
    anchor: 'ai-models',
    keywordsKey: 'settings:connections.providersKeywords',
    labelKey: 'settings:connections.aiModels',
    descriptionKey: 'settings:connections.aiPurpose',
  },
  {
    screen: 'global',
    section: 'connections',
    kind: 'group',
    anchor: 'voice',
    keywordsKey: 'settings:connections.voiceKeywords',
    labelKey: 'settings:connections.voice',
    descriptionKey: 'settings:connections.voicePurpose',
  },
  {
    screen: 'global',
    section: 'connections',
    kind: 'group',
    anchor: 'github',
    labelKey: 'settings:connections.github',
    descriptionKey: 'settings:connections.githubPurpose',
  },
] as const satisfies readonly SettingEntry[]
