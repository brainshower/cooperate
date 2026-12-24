import type { AppSettings, CodingModelDescriptor, CodingThinkingLevel } from '../../shared/types'

export const POC_VOICE_MODELS = [
  // eslint-disable-next-line messages/no-hardcoded-message -- this is the model vendor's product name
  { provider: 'google', id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', providerLabel: 'Google', median: '1.0 s', recommended: true },
  // eslint-disable-next-line messages/no-hardcoded-message -- this is the model vendor's product name
  { provider: 'anthropic', id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', providerLabel: 'Anthropic', median: '2.0 s' },
  // eslint-disable-next-line messages/no-hardcoded-message -- this is the model vendor's product name
  { provider: 'groq', id: 'qwen/qwen3.8-27b', label: 'Qwen3.8-27B', providerLabel: 'Groq', median: '1.9 s' },
]
/** Display names for the provider ids Cate can connect (Cate Agent → Providers),
 *  so a menu row reads "OpenRouter" and not "openrouter" (DGAP-009). The two
 *  disambiguating suffixes the auth catalog carries ("Anthropic (API key)",
 *  "Google Gemini") are dropped: the artboard writes the plain brand name. */
export const VOICE_PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI', 'openai-codex': 'OpenAI', anthropic: 'Anthropic', openrouter: 'OpenRouter',
  google: 'Google', groq: 'Groq', xai: 'xAI', mistral: 'Mistral', deepseek: 'DeepSeek',
  moonshotai: 'Moonshot (Kimi)', zai: 'z.ai (Zhipu)', minimax: 'MiniMax', cerebras: 'Cerebras',
  together: 'Together AI', fireworks: 'Fireworks', huggingface: 'Hugging Face',
  'cloudflare-workers-ai': 'Cloudflare Workers AI', 'vercel-ai-gateway': 'Vercel AI Gateway',
  'github-copilot': 'GitHub Copilot',
}
/** The POC entries carry their own label; everything else resolves through the
 *  map, falling back to the raw id for a provider Cate does not know. */
export function voiceProviderLabel(provider: string | undefined): string {
  if (!provider) return ''
  return POC_VOICE_MODELS.find((p) => p.provider === provider)?.providerLabel
    ?? VOICE_PROVIDER_LABELS[provider] ?? provider
}
export function voiceThinking(model: CodingModelDescriptor): { selectable: boolean; level: CodingThinkingLevel | null } {
  if (!model.reasoning) return { selectable: true, level: null }
  const level = (['off', 'minimal', 'low'] as const).find((l) => model.thinkingLevels?.includes(l))
  return { selectable: level !== undefined, level: level ?? null }
}
export function resolveVoiceModel(models: CodingModelDescriptor[], selected: AppSettings['voiceModel']): CodingModelDescriptor | null {
  const eligible = models.filter((model) => voiceThinking(model).selectable)
  if (selected) return eligible.find((m) => m.provider === selected.provider && m.id === selected.id) ?? null
  return eligible.find((m) => m.provider === 'google' && m.id === 'gemini-3.6-flash') ?? eligible[0] ?? null
}
