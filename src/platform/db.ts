import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { HistoryEntry } from '../core/download/history';
import type { InventoryItem } from '../core/inventory/types';

/**
 * IndexedDB storage for download history and the media inventory. Both the
 * service worker and extension pages open the same database (same origin).
 */

interface MediaGrabSchema extends DBSchema {
  history: { key: string; value: HistoryEntry; indexes: { finishedAt: number } };
  inventory: { key: string; value: InventoryItem; indexes: { downloadedAt: number } };
}

export const DATABASE_NAME = 'mediagrab';
export const DATABASE_VERSION = 1;

let databasePromise: Promise<IDBPDatabase<MediaGrabSchema>> | null = null;

export function openDatabase(): Promise<IDBPDatabase<MediaGrabSchema>> {
  databasePromise ??= openDB<MediaGrabSchema>(DATABASE_NAME, DATABASE_VERSION, {
    upgrade(database, oldVersion) {
      // Each version step only adds what changed, so older databases upgrade in order.
      if (oldVersion < 1) {
        database
          .createObjectStore('history', { keyPath: 'id' })
          .createIndex('finishedAt', 'finishedAt');
        database
          .createObjectStore('inventory', { keyPath: 'id' })
          .createIndex('downloadedAt', 'downloadedAt');
      }
    },
    blocking() {
      // Another context needs a newer version: release our connection.
      void databasePromise?.then((database) => database.close());
      databasePromise = null;
    },
  });
  return databasePromise;
}

async function listNewestFirst<Store extends 'history' | 'inventory'>(
  store: Store,
  index: Store extends 'history' ? 'finishedAt' : 'downloadedAt',
  limit: number,
): Promise<Array<MediaGrabSchema[Store]['value']>> {
  const database = await openDatabase();
  const results: Array<MediaGrabSchema[Store]['value']> = [];
  let cursor = await database
    .transaction(store)
    .store.index(index as never)
    .openCursor(null, 'prev');
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  return results;
}

export async function addHistoryEntry(entry: HistoryEntry): Promise<void> {
  await (await openDatabase()).put('history', entry);
}

export function listHistory(limit = 2000): Promise<HistoryEntry[]> {
  return listNewestFirst('history', 'finishedAt', limit);
}

export async function deleteHistoryEntries(ids: string[]): Promise<void> {
  const transaction = (await openDatabase()).transaction('history', 'readwrite');
  await Promise.all([...ids.map((id) => transaction.store.delete(id)), transaction.done]);
}

export async function clearHistory(): Promise<void> {
  await (await openDatabase()).clear('history');
}

/** Deletes history entries that finished before `cutoff` (epoch ms). */
export async function pruneHistory(cutoff: number): Promise<number> {
  const database = await openDatabase();
  const transaction = database.transaction('history', 'readwrite');
  let removed = 0;
  let cursor = await transaction.store
    .index('finishedAt')
    .openCursor(IDBKeyRange.upperBound(cutoff, true));
  while (cursor) {
    await cursor.delete();
    removed += 1;
    cursor = await cursor.continue();
  }
  await transaction.done;
  return removed;
}

export async function putInventoryItem(item: InventoryItem): Promise<void> {
  await (await openDatabase()).put('inventory', item);
}

export function listInventory(limit = 5000): Promise<InventoryItem[]> {
  return listNewestFirst('inventory', 'downloadedAt', limit);
}

export async function deleteInventoryItems(ids: string[]): Promise<void> {
  const transaction = (await openDatabase()).transaction('inventory', 'readwrite');
  await Promise.all([...ids.map((id) => transaction.store.delete(id)), transaction.done]);
}

export async function clearInventory(): Promise<void> {
  await (await openDatabase()).clear('inventory');
}
