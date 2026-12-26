import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { emptyCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { BadgeUpdater, SIGNS } from './badge';
import { MemoryPersistence, TabStore } from './tab-store';

const TAB = 1;
let store: TabStore;
let badge: BadgeUpdater;
let button: { text?: string; title?: string; color?: string };

beforeEach(() => {
  vi.useFakeTimers();
  fakeBrowser.reset();
  button = {};
  Object.assign(ext, {
    action: {
      setBadgeText: ({ text }: { text: string }) => Promise.resolve(void (button.text = text)),
      setTitle: ({ title }: { title: string }) => Promise.resolve(void (button.title = title)),
      setBadgeBackgroundColor: ({ color }: { color: string }) =>
        Promise.resolve(void (button.color = color)),
    },
  });
  store = new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 9,
    maxStoredBytes: 1_000_000,
    now: () => 1,
    flushDelayMs: 0,
  });
  badge = new BadgeUpdater(store, () => DEFAULT_SETTINGS);
  store.subscribe((tabId) => badge.schedule(tabId));
  open('https://school.test/one');
  const found = classifyCandidate(emptyCandidate('https://cdn.test/clip.mp4', 'dom'));
  if (found.kind !== 'media') throw new Error('expected media');
  store.ingest(TAB, [found], 0);
});

afterEach(() => {
  vi.useRealTimers();
});

function open(pageUrl: string) {
  const page = { documentId: pageUrl, pageUrl, pageTitle: 'Page', incognito: false };
  store.startPage(TAB, page);
}

const settle = () => vi.advanceTimersByTimeAsync(400);

describe('BadgeUpdater', () => {
  it('shows how much can be downloaded', async () => {
    await settle();
    expect(button).toMatchObject({ text: '1', title: 'MediaGrab' });
    open('https://school.test/two');
    await settle();
    expect(button.text).toBe('');
  });

  it('shows a sign for a while, then the number again', async () => {
    await settle();
    badge.show(TAB, SIGNS.working, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(button.text).toBe('…');
    // What the page reports in the meantime does not take the sign away.
    store.updatePage(TAB, { scanned: true });
    await settle();
    expect(button.text).toBe('…');
    badge.show(TAB, SIGNS.done, 2500);
    await settle();
    expect(button).toMatchObject({ text: '✓', title: 'MediaGrab: added to the downloads' });
    await vi.advanceTimersByTimeAsync(2500);
    expect(button).toMatchObject({ text: '1', title: 'MediaGrab', color: '#2459d6' });
  });

  it('points to a problem until the user has read it or left the page', async () => {
    const note = { tone: 'problem', message: 'It was not saved.', at: 1 } as const;
    store.setNote(TAB, note);
    await settle();
    expect(button).toMatchObject({ text: '!', title: 'MediaGrab: It was not saved.' });
    store.setNote(TAB, null);
    await settle();
    expect(button.text).toBe('1');
    store.setNote(TAB, note);
    open('https://school.test/two');
    await settle();
    expect(button).toMatchObject({ text: '', title: 'MediaGrab' });
  });

  it('does not count what is only worth knowing', async () => {
    store.setNote(TAB, { tone: 'info', message: 'This is already in the download queue.', at: 1 });
    await settle();
    expect(button.text).toBe('1');
  });
});
