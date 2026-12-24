import assert from 'node:assert/strict'

export type ModelStep =
  { op: 'add' | 'set'; fields: Record<string, unknown>; id?: string } | { op: 'remove'; id: string }
interface RandomConnector {
  write(plan: ModelStep[]): Promise<unknown>
}
export async function recordSequences(
  engine: RandomConnector,
  independent: () => Map<string, string>,
  seed: number,
) {
  const expected = independent()
  let state = seed >>> 0,
    index = 0
  const draw = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let run = 0; run < 200; run++) {
    const plan: ModelStep[] = []
    for (let i = 0; i < 12; i++) {
      const ids = [...expected.keys()],
        choice = draw(3)
      if (choice === 0 || ids.length < 2) {
        const id = 'n' + ++index,
          name = 'Note ' + draw(10000)
        plan.push({ op: 'add', fields: { id, name } })
        expected.set(id, name)
      } else {
        const id = ids[draw(ids.length)]
        if (choice === 1) {
          const name = 'Changed ' + draw(10000)
          plan.push({ op: 'set', id, fields: { name } })
          expected.set(id, name)
        } else {
          plan.push({ op: 'remove', id })
          expected.delete(id)
        }
      }
    }
    await engine.write(plan)
    assert.deepEqual(independent(), expected, 'sequence ' + run + ', seed ' + seed)
  }
  return { steps: 2400, seed }
}
