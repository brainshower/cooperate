import { t, i18n, type AppKey } from './i18n'
import type { CodingModelDescriptor } from './types'
export function modelPaymentLabel(model: Pick<CodingModelDescriptor, 'provider' | 'method' | 'endpointName'>): string {
  if (model.method === 'custom') return model.endpointName ?? readableProviderName(model.provider)
  if (model.method === 'oauth') {
    if (model.provider === 'anthropic') return t('agent:modelPicker.payment.claude')
    if (model.provider === 'openai-codex') return t('agent:modelPicker.payment.chatgpt')
    if (model.provider === 'github-copilot') return t('agent:modelPicker.payment.copilot')
  }
  return t('agent:modelPicker.payment.apiKey')
}
export function paidModelLabel(model: Pick<CodingModelDescriptor, 'id' | 'label' | 'provider' | 'method' | 'endpointName'>): string {
  return `${model.label || model.id} · ${modelPaymentLabel(model)}`
}


/** Unknown providers still get a readable label rather than an internal slug. */
function readableProviderName(provider: string): string {
  return provider.split(/[-_]+/).map(word=>word ? word[0].toUpperCase()+word.slice(1) : '').join(' ')
}
export function modelCompanyName(model: { provider: string; endpointName?: string }): string {
  if (model.endpointName) return model.endpointName
  const key=`agent:modelFailure.companyNames.${model.provider}` as Extract<AppKey, `agent:modelFailure.companyNames.${string}`>
  return i18n.exists(key) ? String(t(key)) : readableProviderName(model.provider)
}
export function modelSubscriptionName(model: { provider: string; endpointName?: string }): string {
  const key=`agent:modelFailure.subscriptionNames.${model.provider}` as Extract<AppKey, `agent:modelFailure.subscriptionNames.${string}`>
  return i18n.exists(key) ? String(t(key)) : modelCompanyName(model)
}
