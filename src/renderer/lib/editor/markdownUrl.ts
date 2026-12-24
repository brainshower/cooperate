import { defaultUrlTransform } from 'react-markdown'
import { COOPERATE_LINK_SCHEME } from '../../../shared/cooperateLinks'

export const isInAppLink = (href: string) => href.toLowerCase().startsWith(COOPERATE_LINK_SCHEME)

export function markdownUrl(url: string, key: string): string {
  return key === 'href' && isInAppLink(url) ? url : defaultUrlTransform(url)
}
