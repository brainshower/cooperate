import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'

// The mutation sandbox lives inside the checkout; the reference samples live under fixtures/.
export function documentFixtures() {
  let directory=process.cwd()
  for (;;) {
    const root=resolve(directory,'src/test/fixtures/connector-reference')
    if(existsSync(resolve(root,'samples/deck-presenter/review.pptx'))) return root
    const parent=dirname(directory)
    if(parent===directory) throw new Error('Historical document samples were not found.')
    directory=parent
  }
}
