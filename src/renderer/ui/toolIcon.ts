import { GALLERY } from '../../shared/externalTools/gallery'

const phosphorBrands = new Set(['figma', 'github', 'google', 'notion'])

export function toolIcon(tool: { service: string; galleryId?: string; toolId: string; icon?: string }) {
  const brand = GALLERY.find(entry => entry.id === (tool.galleryId ?? tool.toolId))?.icon
  if (brand && phosphorBrands.has(brand)) return { kind: 'brand' as const, value: brand }
  if (tool.toolId === 'gmail') return { kind: 'brand' as const, value: 'mail' }
  if (tool.icon) return { kind: 'server' as const, value: tool.icon }
  const initials = tool.service.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
  return { kind: 'initials' as const, value: initials }
}
