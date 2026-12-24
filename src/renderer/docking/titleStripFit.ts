export type TitleControlFit = 'full' | 'short' | 'folded'

export const MIN_TITLE_WIDTH = 120
const UNFOLD_MARGIN = 24

export function fitTitleControls(available: number, full: number, short: number, previous: TitleControlFit): TitleControlFit {
  if (previous === 'folded' && available < MIN_TITLE_WIDTH + short + UNFOLD_MARGIN) return 'folded'
  if (available >= MIN_TITLE_WIDTH + full) return 'full'
  if (available >= MIN_TITLE_WIDTH + short) return 'short'
  return 'folded'
}
