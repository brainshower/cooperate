// Test Plan: map-panel §4.2.8
import { expect, test } from 'vitest'
import { presentMap, type MapViewState } from './presentation'
import { mapSnapshot, node } from './fixtures.test-support'
const view = (root: string | null = null): MapViewState => ({ root, levels: 3, opened: new Set(), closed: new Set(), selected: null })
test('T-U-5B.2.37 computes three tiers at root', () => { expect(presentMap(mapSnapshot(), view()).flat().map(item => [item.node.id, item.depth])).toStrictEqual([['alpha', 1], ['beta', 2], ['gamma', 3], ['zeta', 1]]) })
test('T-U-5B.2.38 computes three tiers below the drilled node', () => { expect(presentMap(mapSnapshot(), view('beta')).flat().map(item => [item.node.id, item.depth])).toStrictEqual([['gamma', 1], ['delta', 2], ['epsilon', 3]]) })
test('T-U-5B.2.39 chrome follows relative depth', () => { expect(presentMap(mapSnapshot(), view()).flat().map(item => item.chrome)).toStrictEqual(['section', 'card', 'outline', 'section']) })
test('T-U-5B.2.40 filling an empty node does not change its chrome', () => { const empty = presentMap(mapSnapshot([node('alpha'), node('beta', 'alpha')]), view()).flat(); const filled = presentMap(mapSnapshot(), view()).flat(); expect(empty.find(item => item.node.id === 'beta')?.chrome).toBe('card'); expect(filled.find(item => item.node.id === 'beta')?.chrome).toBe('card') })
