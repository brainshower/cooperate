import { expect, test } from 'vitest'
import { modelPaymentLabel, modelCompanyName, modelSubscriptionName } from './modelPaymentLabel'
test.each([
  ['anthropic','oauth','Claude subscription'],['openai-codex','oauth','ChatGPT subscription'],['github-copilot','oauth','GitHub Copilot'],['anthropic','api_key','API key'],['groq','env','API key'],['custom-openai-local','custom','Local server'],
] as const)('phase17 T-U-047 labels %s by method %s', (provider,method,label) => {
  expect(modelPaymentLabel({provider,method,endpointName:'Local server'})).toBe(label)
})

test.each([
 ['oauth','api_key','Claude subscription'],
 ['api_key','oauth','API key'],
 ['env','oauth','API key'],
] as const)('phase17 T-U-047 method %s wins over a conflicting legacy connectionType %s', (method,connectionType,label)=>{
 const descriptor={provider:'anthropic',method,connectionType}
 expect(modelPaymentLabel(descriptor)).toBe(label)
})

test('phase17 keeps company and subscription names distinct',()=>{
 expect(modelCompanyName({provider:'anthropic'})).toBe('Anthropic')
 expect(modelSubscriptionName({provider:'anthropic'})).toBe('Claude')
 expect(modelCompanyName({provider:'amazon-bedrock'})).toBe('Amazon Web Services')
 expect(modelCompanyName({provider:'azure-openai-responses'})).toBe('Microsoft Azure')
 expect(modelCompanyName({provider:'new-company'})).toBe('New Company')
})
