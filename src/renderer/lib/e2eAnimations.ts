/** Functional E2E keeps deterministic geometry; performance E2E keeps real CSS. */
export function installE2EAnimationStyle(visible: boolean): void {
  if (visible) return
  const noAnim = document.createElement('style')
  noAnim.setAttribute('data-cate-e2e-no-animations', '')
  noAnim.textContent =
    '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }'
  document.head.appendChild(noAnim)
}
