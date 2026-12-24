// Voice Models Test Plan T-U-008: the address of an OpenAI-format server, as typed.
import { expect, test } from 'vitest'
import { openAIApiBase, sameOpenAIAddress } from './openAIAddress'

test.each([
  ['http://127.0.0.1:8000', 'http://127.0.0.1:8000/v1'],
  ['http://127.0.0.1:8000/', 'http://127.0.0.1:8000/v1'],
  ['http://127.0.0.1:8000/v1', 'http://127.0.0.1:8000/v1'],
  ['http://127.0.0.1:8000/v1/', 'http://127.0.0.1:8000/v1'],
  ['  https://speech.example/v1///  ', 'https://speech.example/v1'],
  ['https://speech.example/api/openai/v1', 'https://speech.example/api/openai/v1'],
  ['https://speech.example/v1?debug=1#part', 'https://speech.example/v1'],
])('T-U-008 %s is the API base %s', (typed, base) => {
  expect(openAIApiBase(typed)).toBe(base)
})
test.each(['', 'speech box', 'ftp://speech.example', 'file:///v1', 'https://user:secret@speech.example/v1'])('T-U-008 %j is not an address', typed => {
  expect(openAIApiBase(typed)).toBeNull()
})
test('T-U-008 the same server typed two ways is one address', () => {
  expect(sameOpenAIAddress('http://127.0.0.1:8000', 'http://127.0.0.1:8000/v1/')).toBe(true)
  expect(sameOpenAIAddress('http://127.0.0.1:8000/v1', 'http://127.0.0.1:8001/v1')).toBe(false)
  expect(sameOpenAIAddress('not an address', 'not an address')).toBe(false)
})
