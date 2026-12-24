// The brand marks, loaded from resources/brand/*.svg (the files replaced in a rebrand).
// BrandSymbol draws in currentColor; the wordmark's lettering does too, around
// fixed-colour rings. BrandSymbol is the small mark used as the agent
// icon; BrandWordmark is the large one (boot screen, welcome page, welcome and
// update dialogs). A file may name brand facts with `{{brand.*}}` tokens.
import type { ComponentProps } from 'react'
import symbolSvg from '../../../resources/brand/logo-symbol.svg?raw'
import wordmarkSvg from '../../../resources/brand/logo-wordmark.svg?raw'
import { applyBrandTokens, BRAND } from '../../shared/brand'

function parseSvg(svg: string): { viewBox: string; __html: string } {
  return {
    viewBox: /viewBox="([^"]+)"/.exec(svg)?.[1] ?? '0 0 24 24',
    // Markup only: no whitespace text nodes between the shapes.
    __html: svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/>\s+</g, '><').trim(),
  }
}

const SYMBOL = parseSvg(applyBrandTokens(symbolSvg))
const WORDMARK = parseSvg(applyBrandTokens(wordmarkSvg))

interface BrandSymbolProps extends ComponentProps<'svg'> {
  size?: number
  weight?: string
}

export function BrandSymbol({ size = 24, className, weight: _weight, ...rest }: BrandSymbolProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={SYMBOL.viewBox}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...rest}
      dangerouslySetInnerHTML={{ __html: SYMBOL.__html }}
    />
  )
}

export function BrandWordmark(props: ComponentProps<'svg'>) {
  return (
    <svg
      viewBox={WORDMARK.viewBox}
      fill="none"
      overflow="visible"
      role="img"
      aria-label={BRAND.name}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
      dangerouslySetInnerHTML={{ __html: WORDMARK.__html }}
    />
  )
}
