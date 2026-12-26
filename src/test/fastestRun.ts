/** Runs `work` until one run takes under `limitMs`, up to five times, and returns the fastest time.
 *  A busy machine can slow any one run; work that is really too slow is slow in every run. */
export function fastestRun(limitMs: number, work: () => unknown): number {
  let fastest = Infinity
  for (let run = 0; run < 5 && fastest >= limitMs; run += 1) {
    const started = performance.now()
    work()
    fastest = Math.min(fastest, performance.now() - started)
  }
  return fastest
}
