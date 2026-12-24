// =============================================================================
// panelIcons — the Phosphor icon per panel type, split out of the registry so
// leaf UI (the context chip and pill in the Pi chat) can show a capture's
// panel icon without importing the registry's lazy panel components (which
// would close an import cycle back through the chat itself).
// =============================================================================

import type { ComponentType } from 'react'
import * as ToolIcons from '@phosphor-icons/react'
import {
  ChatCircle,
  Terminal,
  Globe,
  FileText,
  SquaresFour,
  FileDoc,
  FileVideo,
  FileAudio,
  MagnifyingGlass,
  PuzzlePiece,
  Eye,
  ListBullets,
  PresentationChart,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'
import { TOOL_MANIFEST } from '../../shared/toolManifest'
import type { PanelState, PanelType } from '../../shared/types'

export type PanelIcon = PhosphorIcon | ComponentType<{ size?: number; className?: string }>

export const PANEL_ICONS: Record<PanelType, PanelIcon> = {
  kanban: ToolIcons[TOOL_MANIFEST.board.icon],
  map: ToolIcons[TOOL_MANIFEST.map.icon],
  terminal: Terminal,
  browser: Globe,
  editor: FileText,
  outline: ListBullets,
  canvas: SquaresFour,
  cateAgent: ChatCircle,
  document: FileDoc,
  search: MagnifyingGlass,
  contextReadout: Eye,
  extension: PuzzlePiece,
  artifact: PresentationChart,
}

/** A document panel's glyph by what it shows (Video Support C-1): FileVideo
 *  for video, FileAudio for audio, FileDoc otherwise. */
export function documentIconFor(documentType: PanelState['documentType']): PanelIcon {
  if (documentType === 'video') return FileVideo
  if (documentType === 'audio') return FileAudio
  return PANEL_ICONS.document
}

/** The icon for a panel record: its type's icon, refined for media documents. */
export function panelIconFor(panel: Pick<PanelState, 'type' | 'documentType'>): PanelIcon {
  return panel.type === 'document' ? documentIconFor(panel.documentType) : PANEL_ICONS[panel.type]
}
