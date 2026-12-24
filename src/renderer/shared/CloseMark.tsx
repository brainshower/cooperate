import type { SVGProps } from 'react'
export default function CloseMark({ size = 12, row = false, style, ...props }: SVGProps<SVGSVGElement> & { size?: number; row?: boolean }) {
  return <svg aria-hidden="true" {...props} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" strokeWidth={1.5} style={{ opacity: row ? 0.55 : 1, ...style }}><path d="M4 4l8 8M12 4l-8 8" /></svg>
}
