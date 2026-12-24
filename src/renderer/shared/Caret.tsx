import type { SVGProps } from 'react'

export interface CaretProps extends SVGProps<SVGSVGElement> {
  size?: number
  direction?: 'right' | 'down' | 'left' | 'up'
}
export default function Caret({ size = 9, direction = 'right', strokeWidth = 2, style, ...props }: CaretProps) {
  const angle = { right: 0, down: 90, left: 180, up: 270 }[direction]
  return <svg aria-hidden="true" {...props} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" strokeWidth={strokeWidth} style={{ flexShrink: 0, transform: `rotate(${angle}deg)`, ...style }}><path d="M6 4l4 4-4 4" /></svg>
}
