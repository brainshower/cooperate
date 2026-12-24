import { expect, test } from 'vitest'
import * as connectionStatusModule from './connectionStatus'
import { activeAnthropicConnection, connectionStatus } from './connectionStatus'
import type { AuthProviderStatus } from './types'
test('phase17 T-U-035 looks up by id and method, resolves one Anthropic connection, '
  + 'and exports no id-only lookup', () => {
  const statuses: AuthProviderStatus[] = [
    { id:'anthropic',method:'env',connected:true,environmentVariable:'ANTHROPIC_API_KEY' },
    { id:'anthropic',method:'api_key',connected:true },
    { id:'anthropic',method:'oauth',connected:true },
    { id:'openai',method:'oauth',connected:true },
    { id:'openai',method:'api_key',connected:false },
  ]
  expect(connectionStatus(statuses,'anthropic','env')?.environmentVariable).toBe('ANTHROPIC_API_KEY')
  // OpenAI's two methods coexist; each is found only by its own method.
  expect(connectionStatus(statuses,'openai','oauth')?.connected).toBe(true)
  expect(connectionStatus(statuses,'openai','api_key')?.connected).toBe(false)
  expect(connectionStatus(statuses,'openai','env')).toBeUndefined()
  expect(activeAnthropicConnection(statuses)?.method).toBe('oauth')
  const withoutSignIn = statuses.filter(status => status.method !== 'oauth')
  expect(activeAnthropicConnection(withoutSignIn)?.method).toBe('api_key')
  expect(activeAnthropicConnection([])).toBeUndefined()
  // The only exports are the method-aware lookup and the Anthropic resolver.
  expect(Object.keys(connectionStatusModule).sort())
    .toStrictEqual(['activeAnthropicConnection', 'connectionStatus'])
  expect(connectionStatus).toHaveLength(3)
})
