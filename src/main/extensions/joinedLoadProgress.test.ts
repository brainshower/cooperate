// Joined extension loading — what a page has received so far, for the status its window shows
// NO-TRACE: Remote Window Loading, a smaller feature with no Test Plan.
import { describe, expect, it } from 'vitest'
import { createLoadTally, importedTails, pageTails } from './joinedLoadProgress'

function setup() {
  let time = 0
  const tally = createLoadTally(() => time)
  return { tally, wait: (ms: number) => { time += ms } }
}

describe('what a page has received', () => {
  it('names a library without its build mark, and a shared part, which has no other name, with it', () => {
    const tally = createLoadTally(() => 0)
    for (const tail of ['__kit/modules/lucide-react.js', '__kit/chunks/c4Diagram-CRA5TL53-FTZKVKKV.js', '__kit/chunks/chunk-25KVF5ZE.js']) tally.requested(tail)
    expect(tally.snapshot().files.map(file => file.name)).toStrictEqual(['lucide-react', 'c4Diagram', 'chunk-25KVF5ZE'])
  })

  it('lists each file as it goes from known, to loading, to received, with the total known so far', () => {
    const { tally } = setup()
    tally.begin()
    const main = tally.requested('main.jsx')
    main.bytes(2_000)
    main.found(['__kit/modules/react.js', '__kit/modules/lucide-react.js'])
    main.done()
    const react = tally.requested('__kit/modules/react.js')
    react.bytes(500)
    expect(tally.snapshot()).toMatchObject({
      total: 3, done: 1, failed: 0, bytes: 2_500,
      files: [
        { name: 'main.jsx', bytes: 2_000, state: 'done' },
        { name: 'react', bytes: 500, state: 'loading' },
        { name: 'lucide-react', bytes: 0, state: 'waiting' },
      ],
    })
  })

  it('counts a file asked for twice once, received only when neither still waits for it', () => {
    const { tally } = setup()
    const first = tally.requested('main.jsx')
    const second = tally.requested('main.jsx')
    first.done()
    expect(tally.snapshot()).toMatchObject({ total: 1, done: 0 })
    second.done()
    expect(tally.snapshot()).toMatchObject({ total: 1, done: 1 })
  })

  it('starts over when its page is loaded again, whatever the one before still asks for', () => {
    const { tally } = setup()
    const file = tally.requested('main.jsx')
    file.bytes(100)
    tally.begin()
    file.bytes(100)
    file.failed()
    expect(tally.snapshot()).toMatchObject({ total: 0, bytes: 0, failed: 0, files: [] })
  })

  it('says what each file is for: the page\'s code, its data, or only its looks', () => {
    const { tally } = setup()
    for (const [name, type] of [['', 'mainFrame'], ['a.js', 'script'], ['a.css', 'stylesheet'], ['a.json', 'xhr'], ['a.png', 'image'], ['a.woff2', 'font']]) tally.requested(name, type)
    expect(tally.snapshot().files.map(file => file.kind)).toStrictEqual(['code', 'code', 'code', 'data', 'media', 'media'])
  })

  it('a file that did not arrive is failed until it is asked for again; one the window no longer wants is not', () => {
    const { tally } = setup()
    tally.requested('main.jsx').failed()
    tally.requested('old.js').cancelled()
    expect(tally.snapshot()).toMatchObject({ failed: 1, total: 1, files: [{ name: 'main.jsx', state: 'failed' }] })
    tally.requested('main.jsx').done()
    expect(tally.snapshot()).toMatchObject({ failed: 0, done: 1 })
  })

  it('says how fast data arrives now, and for how long none has', () => {
    const { tally, wait } = setup()
    const file = tally.requested('big.js')
    wait(1_000)
    file.bytes(50_000)
    wait(1_000)
    file.bytes(50_000)
    expect(tally.snapshot()).toMatchObject({ bytesPerSecond: 50_000, quietMs: 0 })
    wait(10_000)
    expect(tally.snapshot()).toMatchObject({ bytesPerSecond: 0, quietMs: 10_000 })
  })

  it('knows when the page asks for its data, and when that got no answer', () => {
    const { tally } = setup()
    expect(tally.snapshot()).toMatchObject({ reading: false, callsFailed: 0 })
    const answered = tally.called('cate.panel.attach')
    expect(tally.snapshot().reading).toBe(false)
    answered(true)
    tally.called('cate.data.read')(false)
    expect(tally.snapshot()).toMatchObject({ reading: true, callsFailed: 1 })
    tally.begin()
    expect(tally.snapshot()).toMatchObject({ reading: false, callsFailed: 0 })
  })

  it('knows how many calls still wait, and takes an answer as something received', () => {
    const { tally, wait } = setup()
    const answered = tally.called('cate.data.read')
    wait(9_000)
    expect(tally.snapshot()).toMatchObject({ callsOpen: 1, quietMs: 9_000 })
    answered(true)
    expect(tally.snapshot()).toMatchObject({ callsOpen: 0, quietMs: 0 })
  })
})

describe('the files a file asks for', () => {
  it('are a module\'s own imports, relative or of the kit, not libraries, addresses or import() calls', () => {
    const code = `import{a}from"./chunk-1.js";import React from '/ext/tok/__kit/modules/react.js'
export * from "../lib/x.js?v=2"; import "./panel.css?module"
import("./later.js"); const u = "./not-an-import.js"; import x from "react"; import y from "https://example.com/y.js"`
    expect(importedTails(code, 'parts/main.jsx')).toStrictEqual(['parts/chunk-1.js', '__kit/modules/react.js', 'lib/x.js', 'parts/panel.css'])
  })

  it('are a page\'s scripts and stylesheets', () => {
    const html = '<link rel="stylesheet" href="style.css"><script src="/ext/tok/__kit/tailwind.js"></script><script type="module" src="./main.jsx"></script><a href="other.html">x</a><script>1</script>'
    expect(pageTails(html, '')).toStrictEqual(['style.css', '__kit/tailwind.js', 'main.jsx'])
  })
})
