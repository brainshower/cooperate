// Opt-in live checks use the same sign-in broker as the own app-driver copy.
// Only the synthetic workspace and a throwaway profile are visible to the test.
import { _electron } from 'playwright'
import { mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'

export async function launchTimelineDriver(home: string) {
  const { driverCopy, driverCopyEnv, driverWhere } = await import(path.resolve('scripts/appDriverPaths.mjs'))
  home = await realpath(home)
  const root = path.join(home, 'workspace')
  await mkdir(root)
  const tarball = (await readdir('dist-runtime')).find(name => /^cate-runtime-.*\.tgz$/.test(name))
  if (!tarball) throw new Error('dist-runtime/*.tgz')
  const env = driverCopyEnv({
    ...driverCopy('own',driverWhere()), profile:path.join(home,'profile'),
    runtimeRoot:path.join(home,'runtime'), serveRoot:path.join(home,'serve'),
  }, {
    base:{ HOME:home, PATH:process.env.PATH, TMPDIR:process.env.TMPDIR, CATE_LIVE_TIMELINE:'1' },
    bundle:path.resolve('dist-runtime/runtime.cjs'), tarball:path.resolve('dist-runtime',tarball),
  })
  const app = await _electron.launch({ args:['-r',path.resolve('e2e/fixtures/secure-storage-stand-in.cjs'),'.'], env })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('[data-canvas-area]')
    await page.waitForFunction(async () => (await window.electronAPI.runtimeLocalStatus()).phase === 'connected',null,{timeout:60000})
    const opened = page.evaluate(dir => window.__cateE2E!.setWorkspaceRoot(dir), root)
    await page.getByRole('button',{name:'Trust and open'}).click({timeout:5000}).catch(()=>{})
    if (!await opened) throw new Error(root)
    return {
      close: () => app.close(),
      ask: (provider:string, model:string, prompt:string) => app.evaluate((_,args) => {
        const run = Reflect.get(globalThis,'__cateLiveTimeline')
        if (!run) throw new Error('__cateLiveTimeline')
        return run(args) as Promise<string>
      }, { root, prompt, model:{ provider, model } }),
    }
  } catch (error) { await app.close(); throw error }
}
