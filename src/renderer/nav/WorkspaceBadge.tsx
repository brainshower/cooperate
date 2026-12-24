// A workspace's badge: its first letter on its own colour. Shared by the
// workspace switcher and the Workspace Chooser's rows (Build Spec C-31).

export function WorkspaceBadge({ name, color, size = 18 }: { name: string; color?: string; size?: number }) {
  return (
    <span aria-hidden data-workspace-badge className="grid flex-none place-items-center rounded-[5px] text-[10px] font-bold text-primary"
      style={{ width: size, height: size, background: color || 'var(--surface-5)' }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}
