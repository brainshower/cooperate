import { useState, type CSSProperties } from 'react'
import { EnvelopeSimple, FigmaLogo, GithubLogo, GoogleLogo, NotionLogo } from '@phosphor-icons/react'
import { ACCENT_PALETTE } from '../../shared/colors'
import { toolIcon } from './toolIcon'
import './externalToolMark.css'

const logos = { figma: FigmaLogo, github: GithubLogo, google: GoogleLogo, notion: NotionLogo, mail: EnvelopeSimple }

export function ExternalToolMark({ toolId, service, galleryId, icon, className = '' }: {
  toolId: string; service: string; galleryId?: string; icon?: string; className?: string
}) {
  const [failedImage, setFailedImage] = useState<string>()
  const mark = toolIcon({ toolId, service, galleryId, icon: icon === failedImage ? undefined : icon })
  const Logo = mark.kind === 'brand' ? logos[mark.value as keyof typeof logos] : undefined
  const color = ACCENT_PALETTE[[...toolId].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % ACCENT_PALETTE.length].workspace
  return <span aria-hidden="true" className={`external-tools-mark ${className}`} data-icon-kind={mark.kind}
    style={{ '--tool-icon-color': color } as CSSProperties}>
    {Logo ? <Logo size={18} weight="fill" /> : mark.kind === 'server'
      ? <img src={mark.value} alt="" referrerPolicy="no-referrer" onError={() => setFailedImage(mark.value)} />
      : mark.value}
  </span>
}
