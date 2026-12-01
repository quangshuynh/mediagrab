import { siteDomain } from '../core/security/url';
import { ext } from './browser';

/**
 * Optional permission handling. Website access is never required at install
 * time: users grant it per site or for all sites, and can revoke it at any time
 * from MediaGrab's settings or the browser's extension page.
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
  if (IP_OR_LOCAL.test(domain)) return [`http://${domain}/*`, `https://${domain}/*`];
  return [`*://${domain}/*`, `*://*.${domain}/*`];
}

export async function grantedOrigins(): Promise<string[]> {
  const all = await ext.permissions.getAll();
  return all.origins ?? [];
}

export async function hasAllSitesAccess(): Promise<boolean> {
  return ext.permissions.contains({ origins: ALL_SITES_ORIGINS });
}

export async function hostAccessFor(url: string | null | undefined): Promise<HostAccess> {
  if (await hasAllSitesAccess()) return 'all';
  const patterns = url ? siteAccessPatterns(url) : [];
  if (patterns.length === 0) return 'none';
  return (await ext.permissions.contains({ origins: patterns.slice(0, 1) })) ? 'site' : 'none';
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
