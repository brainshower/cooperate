import { englishT } from '../../shared/i18n'
import type { Cookie, Session } from 'electron'
import { isIP } from 'node:net'
import { getDomain, parse } from 'tldts'

/** REQ-046. Cookie values never cross IPC. Electron supplies no creation time:
 * newest is the latest cookie change observed this run; 0 means unknown. */
export function createResearchGrants(ses: Pick<Session, 'cookies' | 'clearStorageData'>, now = Date.now) {
  const changed = new Map<string, number>()
  // Cookie domains may spell IPv6 with or without brackets. Use a URL-safe
  // authority in both the grant list and all cookie/storage removal URLs.
  const urlHost = (host: string) => isIP(host) === 6 ? `[${host}]` : host
  const domain = (cookie: Cookie) => urlHost((cookie.domain ?? '').replace(/^\./, '').toLowerCase())
  const key = (cookie: Cookie) => JSON.stringify([cookie.domain, cookie.path, cookie.name])
  const site = (host: string) => getDomain(host, { allowPrivateDomains: true }) ?? host
  ses.cookies.on('changed', (_event, cookie, _cause, removed) => {
    if (removed) changed.delete(key(cookie))
    else changed.set(key(cookie), now())
  })
  return {
    async list() {
      const groups = new Map<string, { host: string; cookieCount: number; newest: number }>()
      for (const cookie of await ses.cookies.get({})) {
        const host = site(domain(cookie))
        if (!host) continue
        const group = groups.get(host) ?? { host, cookieCount: 0, newest: 0 }
        group.cookieCount++
        group.newest = Math.max(group.newest, changed.get(key(cookie)) ?? 0)
        groups.set(host, group)
      }
      return [...groups.values()].sort((a, b) => b.newest - a.newest || a.host.localeCompare(b.host))
    },
    async clearResearchSite(host: string) {
      // Only a listed registrable site (or localhost/IP) can be cleared.
      const parsed = typeof host === 'string' ? parse(host, { allowPrivateDomains: true }) : null
      const ipv6 = typeof host === 'string' && host.startsWith('[') && host.endsWith(']')
        && isIP(host.slice(1, -1)) === 6
      if (typeof host !== 'string' || !host || host !== host.toLowerCase()
        || host !== site(host) || (!ipv6 && !/^[a-z0-9_.-]+$/.test(host))
        || (!parsed?.domain && (parsed?.isIcann || parsed?.isPrivate))) throw new Error(englishT('main:researchGrants.invalidSite'))
      const cookies = (await ses.cookies.get({})).filter(cookie => {
        const name = domain(cookie)
        return name === host || name.endsWith(`.${host}`)
      })
      for (const cookie of cookies) {
        await ses.cookies.remove(`${cookie.secure ? 'https' : 'http'}://${domain(cookie)}${cookie.path || '/'}`, cookie.name)
      }
      for (const scheme of ['https', 'http']) await ses.clearStorageData({ origin: `${scheme}://${host}` })
      return { removed: cookies.length }
    },
  }
}
