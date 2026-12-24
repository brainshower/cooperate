export function percentile(x: number[], p: number): number
export function mean(x: number[]): number
export function median(x: number[]): number
export function iqr(x: number[]): number
export function mad(x: number[]): number
export function spearmanTrend(x: number[]): number
export function mulberry32(seed: number): () => number
export function bootstrapDiffCI(a: number[], b: number[], options?: { B?: number; seed?: number }): [number, number]
export function refreshPeriods(ms: number, refreshPeriodMs: number): number
export function withinRefreshPeriods(ms: number, refreshPeriodMs: number, multiple: number): boolean
