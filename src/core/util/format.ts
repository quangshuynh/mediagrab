/** Human-readable formatting for media metadata. Unknown values read "Unknown". */

const UNKNOWN = 'Unknown';
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

function trimNumber(value: number): string {
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return String(Number(value.toFixed(digits)));
}

export function formatBytes(bytes: number | null, estimate = false): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return UNKNOWN;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 ? `${Math.round(value)} B` : `${trimNumber(value)} ${BYTE_UNITS[unit]}`;
  return estimate ? `≈ ${text}` : text;
}

export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return UNKNOWN;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

export function formatBitrate(bitsPerSecond: number | null): string {
  if (bitsPerSecond == null || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) {
    return UNKNOWN;
  }
  if (bitsPerSecond < 1_000_000) return `${Math.round(bitsPerSecond / 1000)} kbps`;
  return `${Number((bitsPerSecond / 1_000_000).toFixed(1))} Mbps`;
}

export function formatResolution(width: number | null, height: number | null): string {
  if (width != null && height != null) return `${width}×${height}`;
  if (height != null) return `${height}p`;
  if (width != null) return `${width}w`;
  return UNKNOWN;
}

export function formatEta(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  if (total < 60) return `${total}s left`;
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s left`;
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m left`;
}

export function formatSpeed(bytesPerSecond: number | null): string {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** "A, B and C"; from the fourth name on "A, B, C and 2 more". */
export function formatList(names: string[], most = 3): string {
  const rest = names.length - most;
  const all = rest > 0 ? [...names.slice(0, most), `${rest} more`] : names;
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
}
