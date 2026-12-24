import type { BoardPosition } from '../../shared/boards'

/** Literal, hand-checked expectations shared by the map and board contract tests. */
export const movePlacementCases: Array<{ name: string; initial: string[]; outside?: string[]; selected: string[]; position?: BoardPosition; expected: string[] }> = [
  { name: 'nonadjacent reversed items to top', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'B'], position: 'top', expected: ['D', 'B', 'A', 'C', 'E'] },
  { name: 'nonadjacent reversed items to bottom', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'B'], position: 'bottom', expected: ['A', 'C', 'E', 'D', 'B'] },
  { name: 'nonadjacent reversed items to middle', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'B'], position: 2, expected: ['A', 'D', 'B', 'C', 'E'] },
  { name: 'numeric first slot', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'B'], position: 1, expected: ['D', 'B', 'A', 'C', 'E'] },
  { name: 'numeric last slot after removal', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'B'], position: 4, expected: ['A', 'C', 'E', 'D', 'B'] },
  { name: 'adjacent group moving downward', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['A', 'B'], position: 3, expected: ['C', 'D', 'A', 'B', 'E'] },
  { name: 'adjacent group moving upward', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'E'], position: 2, expected: ['A', 'D', 'E', 'B', 'C'] },
  { name: 'group already at top', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['A', 'B'], position: 'top', expected: ['A', 'B', 'C', 'D', 'E'] },
  { name: 'group already at bottom', initial: ['A', 'B', 'C', 'D', 'E'], selected: ['D', 'E'], position: 'bottom', expected: ['A', 'B', 'C', 'D', 'E'] },
  { name: 'reversing whole destination at top', initial: ['A', 'B', 'C'], selected: ['C', 'B', 'A'], position: 'top', expected: ['C', 'B', 'A'] },
  { name: 'reversing whole destination at bottom', initial: ['A', 'B', 'C'], selected: ['C', 'B', 'A'], position: 'bottom', expected: ['C', 'B', 'A'] },
  { name: 'reversing whole destination at only numeric slot', initial: ['A', 'B', 'C'], selected: ['C', 'B', 'A'], position: 1, expected: ['C', 'B', 'A'] },
  { name: 'one-item list moving to middle', initial: ['A', 'B', 'C'], selected: ['C'], position: 2, expected: ['A', 'C', 'B'] },
  { name: 'explicit same destination with omitted position', initial: ['A', 'B', 'C'], selected: ['B', 'A'], expected: ['C', 'B', 'A'] },
  { name: 'different source to top', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 'top', expected: ['Y', 'X', 'A', 'B', 'C'] },
  { name: 'different source to bottom', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 'bottom', expected: ['A', 'B', 'C', 'Y', 'X'] },
  { name: 'different source to middle', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 2, expected: ['A', 'Y', 'X', 'B', 'C'] },
  { name: 'different source with omitted position', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['Y', 'X'], expected: ['A', 'B', 'C', 'Y', 'X'] },
  { name: 'mixed source and destination to top', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['X', 'B', 'Y'], position: 'top', expected: ['X', 'B', 'Y', 'A', 'C'] },
  { name: 'mixed source and destination to bottom', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['X', 'B', 'Y'], position: 'bottom', expected: ['A', 'C', 'X', 'B', 'Y'] },
  { name: 'mixed source and destination to middle', initial: ['A', 'B', 'C'], outside: ['X', 'Y'], selected: ['X', 'B', 'Y'], position: 2, expected: ['A', 'X', 'B', 'Y', 'C'] },
  { name: 'empty destination at top', initial: [], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 'top', expected: ['Y', 'X'] },
  { name: 'empty destination at bottom', initial: [], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 'bottom', expected: ['Y', 'X'] },
  { name: 'empty destination at first numeric slot', initial: [], outside: ['X', 'Y'], selected: ['Y', 'X'], position: 1, expected: ['Y', 'X'] },
  { name: 'empty destination with omitted position', initial: [], outside: ['X', 'Y'], selected: ['Y', 'X'], expected: ['Y', 'X'] },
  { name: 'one remaining destination item before group', initial: ['A', 'B', 'C'], selected: ['C', 'A'], position: 2, expected: ['B', 'C', 'A'] },
  { name: 'one remaining destination item after group', initial: ['A', 'B', 'C'], selected: ['C', 'A'], position: 1, expected: ['C', 'A', 'B'] },
]

export const invalidMovePositions = [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '2', 'middle', '', null, true] as const
