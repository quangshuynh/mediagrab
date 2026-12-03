import { siteDomain } from '../core/security/url';
import { ext } from './browser';

/**
 * Optional permission handling. Website access is never required at install
 * time: users grant it per site or for all sites, and can revoke it at any time
 * from MediaGrab's settings or the browser's extension page.
 *
 * The browser refuses a whole request unless each match pattern in it lies
 * within one of the manifest's optional host permissions (every http address,
 * every https address) on its own. `*://` patterns do not: they mean both.
 *
 * `request*` functions must be called from a user gesture in an extension page.
 */

export const ALL_SITES_ORIGINS = ['http://*/*', 'https://*/*'];
export type HostAccess = 'all' | 'site' | 'none';

const IP_OR_LOCAL = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]|localhost)$/i;

/**
 * Match patterns covering a page's site: the host and its subdomains, so media
 * served from e.g. `cdn.example.com` is covered by access to `example.com`.
 */
export function siteAccessPatterns(url: string): string[] {
  const domain = siteDomain(url);
  if (!domain) return [];
  const hosts = IP_OR_LOCAL.test(domain) ? [domain] : [domain, `*.${domain}`];
  return hosts.flatMap((host) => [`http://${host}/*`, `https://${host}/*`]);
}

export async function grantedOrigins(): Promise<string[]> {
  const all = await ext.permissions.getAll();
  return all.origins ?? [];
}

export async function hasAllSitesAccess(): Promise<boolean> {
  return ext.permissions.contains({ origins: ALL_SITES_ORIGINS });
}

/** How MediaGrab may read a page without a click: as one of all websites, as an allowed site, or not. */
export async function hostAccessFor(url: string | null | undefined): Promise<HostAccess> {
  if (!url || !/^https?:\/\//i.test(url)) return 'none';
  if (await hasAllSitesAccess()) return 'all';
  return (await hasOriginAccess(url)) ? 'site' : 'none';
}

/** A site the user allowed by itself, with the patterns granted for it. */
export interface AllowedSite {
  site: string;
  origins: string[];
}

export interface SiteAccess {
  allSites: boolean;
  /** Sites allowed one by one, apart from access to all websites. */
  sites: AllowedSite[];
}

/** What MediaGrab may read without a click, as the user allowed it. */
export async function siteAccess(): Promise<SiteAccess> {
  const [allSites, origins] = await Promise.all([hasAllSitesAccess(), grantedOrigins()]);
  const sites = new Map<string, string[]>();
  for (const origin of origins) {
    // The host without its subdomain wildcard. Patterns for all websites have none.
    const site = /^[^:]+:\/\/(?:\*\.)?([^/*]+)\//.exec(origin)?.[1];
    if (site) sites.set(site, [...(sites.get(site) ?? []), origin]);
  }
  return {
    allSites,
    sites: [...sites]
      .map(([site, siteOrigins]) => ({ site, origins: siteOrigins }))
      .sort((a, b) => a.site.localeCompare(b.site)),
  };
}

export async function hasOriginAccess(url: string): Promise<boolean> {
  try {
    const origin = new URL(url);
    return await ext.permissions.contains({
      origins: [`${origin.protocol}//${origin.hostname}/*`],
    });
  } catch {
    return false;
  }
}

export function requestSiteAccess(url: string): Promise<boolean> {
  const patterns = siteAccessPatterns(url);
  if (patterns.length === 0) return Promise.resolve(false);
  return ext.permissions.request({ origins: patterns });
}

export function requestOriginAccess(urls: string[]): Promise<boolean> {
  const origins = [
    ...new Set(
      urls.flatMap((url) => {
        try {
          const parsed = new URL(url);
          return [`${parsed.protocol}//${parsed.hostname}/*`];
        } catch {
          return [];
        }
      }),
    ),
  ];
  return origins.length > 0 ? ext.permissions.request({ origins }) : Promise.resolve(false);
}

export function requestAllSitesAccess(): Promise<boolean> {
  return ext.permissions.request({ origins: ALL_SITES_ORIGINS });
}

export function revokeOrigins(origins: string[]): Promise<boolean> {
  return ext.permissions.remove({ origins });
}

export function hasNotificationsPermission(): Promise<boolean> {
  return ext.permissions.contains({ permissions: ['notifications'] });
}

export function requestNotificationsPermission(): Promise<boolean> {
  return ext.permissions.request({ permissions: ['notifications'] });
}

export function revokeNotificationsPermission(): Promise<boolean> {
  return ext.permissions.remove({ permissions: ['notifications'] });
}
