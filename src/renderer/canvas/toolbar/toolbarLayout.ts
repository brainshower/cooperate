// Shared sizes and sides for the toolbar's three layouts (Toolbar and Sidebar
// REQ-006, Build Spec B.3). The bottom bar and its compact fly-out use 36 px
// buttons with 18 px glyphs; the right rail uses 32 px buttons with 16 px glyphs.

export type ToolbarLayout = 'horizontal' | 'compact' | 'rail'
/** Where a toolbar button's tooltip opens: away from the edge the toolbar sits on. */
export type ToolbarTooltipSide = 'top' | 'right' | 'left'
export type ToolbarButtonSize = 'regular' | 'rail'

export const TOOLBAR_BUTTON_BOX: Record<ToolbarButtonSize, string> = { regular: 'w-9 h-9', rail: 'w-8 h-8' }
export const TOOLBAR_GLYPH: Record<ToolbarButtonSize, number> = { regular: 18, rail: 16 }
/** Keyboard focus looks like hover on every toolbar button (Toolbar and Sidebar
 *  Design Gaps DGAP-003). A button whose text colour carries a state (Voice
 *  recording, Show agent activity on) takes only the background. */
export const TOOLBAR_FOCUS = 'focus-visible:bg-hover-strong focus-visible:text-primary'
export const TOOLBAR_FOCUS_BG = 'focus-visible:bg-hover-strong'

export const toolbarButtonSize = (layout: ToolbarLayout): ToolbarButtonSize => (layout === 'rail' ? 'rail' : 'regular')
export const toolbarTooltipSide = (layout: ToolbarLayout): ToolbarTooltipSide =>
  layout === 'horizontal' ? 'top' : layout === 'compact' ? 'right' : 'left'
export const toolbarMenuSide = (layout: ToolbarLayout): 'up' | 'right' | 'left' =>
  layout === 'horizontal' ? 'up' : layout === 'compact' ? 'right' : 'left'
