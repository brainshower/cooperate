// Test Plan: map-panel §4.2.20
import { readFileSync } from 'fs'
import { expect, expectTypeOf, test } from 'vitest'
import type { MapOperationMap, MapOperationRequest } from './maps'
test('T-U-5B.2.89 request is derived from all thirty operation argument types', () => {
  type Expected = { [K in keyof MapOperationMap]: { operation: K; args: MapOperationMap[K] } }[keyof MapOperationMap]
  expectTypeOf<MapOperationRequest>().toEqualTypeOf<Expected>()
  const source = readFileSync(new URL('./maps.ts', import.meta.url), 'utf8')
  expect(source).toMatch(/MapOperationRequest\s*=\s*\{\s*\[K in MapOperation\]:\s*\{ operation: K; args: MapOperationMap\[K\] \} \}\[MapOperation\]/)
  expect(source.match(/export interface MapOperationMap \{([\s\S]*?)\n\}/)![1].trim().split('\n')).toHaveLength(30)
})
