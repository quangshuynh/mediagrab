import type { Persistence } from '../background/tab-store';
import { migrateSettings, SETTINGS_STORAGE_KEY, type Settings } from '../core/settings/settings';
import { ext } from './browser';

/**
 * Storage areas:
 * - `storage.local`: settings (non-sensitive, persistent).
 * - `storage.session`: detected media and the download queue. Kept in memory
 *   by the browser, cleared when the browser closes, never written to disk,
 *   and readable only by trusted extension contexts (not content scripts).
 * - IndexedDB (see db.ts): download history and the media inventory.
 */

export async function loadSettings(): Promise<Settings> {
  const stored = await ext.storage.local.get(SETTINGS_STORAGE_KEY);
  return migrateSettings(stored[SETTINGS_STORAGE_KEY]);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await ext.storage.local.set({ [SETTINGS_STORAGE_KEY]: migrateSettings(settings) });
}

export function onSettingsChanged(callback: (settings: Settings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
    if (areaName !== 'local') return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (change) callback(migrateSettings(change.newValue));
  };
  ext.storage.onChanged.addListener(listener);
  return () => ext.storage.onChanged.removeListener(listener);
}

/** Session-storage persistence scoped to keys with a prefix. */
export class SessionPersistence implements Persistence {
  constructor(private readonly prefix: string) {}

  async getAll(): Promise<Record<string, unknown>> {
    const all = await ext.storage.session.get(null);
    return Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith(this.prefix)));
  }

  async set(items: Record<string, string>): Promise<void> {
    await ext.storage.session.set(items);
  }

  async remove(keys: string[]): Promise<void> {
    await ext.storage.session.remove(keys);
  }
}

/** A value written by `sessionSet`. */
export async function sessionGet<T>(key: string): Promise<T | undefined> {
  const { [key]: text } = await ext.storage.session.get(key);
  return typeof text === 'string' ? (JSON.parse(text) as T) : undefined;
}

/** Values are written as text: it takes less of the room that the browser gives, and less time. */
export async function sessionSet(key: string, value: unknown): Promise<void> {
  await ext.storage.session.set({ [key]: JSON.stringify(value) });
}
