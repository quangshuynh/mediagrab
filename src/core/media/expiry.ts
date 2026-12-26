/** Parameters and parts of signed folders that give the end as a point in time. */
const END_PARAM = /^(?:exp|expires?|expiry|expiration)$/i;
/** Signed values such as "st=1700000000~exp=1700000300~acl=/*~hmac=0a1b". */
const SIGNED_LIST = /(?:^|~)exp=(\d+)(?:~|$)/i;
const JSON_WEB_TOKEN = /^[\w-]+\.([\w-]+)\.[\w-]*$/;

/** Seconds or milliseconds since 1970. Small numbers are something else, such as a duration. */
function pointInTime(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 1e9) return null;
  return number < 1e11 ? number * 1000 : number;
}

/** What a token says about its own end. Nothing else in it is read. */
function endOfToken(value: string): number | null {
  const claims = JSON_WEB_TOKEN.exec(value)?.[1];
  if (!claims) return null;
  try {
    const { exp } = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: unknown;
    };
    return pointInTime(exp);
  } catch {
    return null;
  }
}

/** Amazon and Google state when an address was signed, and for how many seconds it works. */
function endOfPresigned(params: URLSearchParams): number | null {
  const byName = new Map([...params].map(([name, value]) => [name.toLowerCase(), value]));
  for (const vendor of ['x-amz', 'x-goog']) {
    const signed = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(
      byName.get(`${vendor}-date`) ?? '',
    );
    const seconds = Number(byName.get(`${vendor}-expires`));
    if (!signed || !(seconds > 0)) continue;
    const [year = 0, month = 1, day, hour, minute, second] = signed.slice(1).map(Number);
    return Date.UTC(year, month - 1, day, hour, minute, second) + seconds * 1000;
  }
  return null;
}

/**
 * When a signed address stops working (milliseconds since 1970), as far as the
 * address itself says so; null when it does not. Servers may still refuse it
 * earlier.
 */
export function expiryOf(url: string): number | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const ends = [
    endOfPresigned(parsed.searchParams),
    ...[...parsed.searchParams].map(
      ([name, value]) =>
        (END_PARAM.test(name) ? pointInTime(value) : null) ??
        pointInTime(SIGNED_LIST.exec(value)?.[1]) ??
        endOfToken(value),
    ),
    ...parsed.pathname
      .split('/')
      .map((folder) => pointInTime(SIGNED_LIST.exec(folder)?.[1]) ?? endOfToken(folder)),
  ].filter((end) => end != null);
  return ends.length > 0 ? Math.min(...ends) : null;
}

/** The address has said itself that it no longer works. */
export function isExpired(url: string, now: number): boolean {
  const end = expiryOf(url);
  return end != null && end <= now;
}
