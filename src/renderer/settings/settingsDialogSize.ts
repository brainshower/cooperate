/** Dimensions in this window's CSS pixels, including its interface scale. */
export function settingsDialogSize(
  width: number,
  height: number,
): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(980, Math.max(720, width * 0.92), width - 32)),
    height: Math.max(0, Math.min(760, Math.max(520, height * 0.85), height - 32)),
  }
}
