import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { emptyCandidate, type MediaCandidate } from '../core/media/candidate';
import { classifyCandidate } from '../core/media/classify';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { buildLibrary, buildTabState } from './requests';
import { MemoryPersistence, TabStore, type PageStart } from './tab-store';

const NOW = 1_750_000_000_000;
let store: TabStore;

beforeEach(() => {
  fakeBrowser.reset();
  Object.assign(ext, { permissions: { contains: () => Promise.resolve(false) } });
  store = new TabStore(new MemoryPersistence(), {
    maxRecordsPerTab: 50,
    maxEarlierPerTab: 100,
    keepEarlier: () => true,
    maxTabs: 9,
    now: () => NOW,
    flushDelayMs: 0,
  });
});

const media = (url: string, overrides: Partial<MediaCandidate> = {}) => {
  const found = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides });
  if (found.kind !== 'media') throw new Error('expected media');
  return found;
};

let documents = 0;
/** Opens a page in a tab, with the files that MediaGrab finds on it. */
async function show(
  url: string,
  files: string[],
  page: Partial<PageStart> & { tab?: number } = {},
) {
  const { tab, ...overrides } = page;
  const tabId = tab ?? (await fakeBrowser.tabs.create({ url })).id ?? 0;
  if (tab != null) await fakeBrowser.tabs.update(tab, { url });
  store.startPage(tabId, {
    documentId: `doc-${++documents}`,
    pageUrl: url,
    pageTitle: new URL(url).pathname.slice(1),
    incognito: false,
    ...overrides,
  });
  store.ingest(
    tabId,
    files.map((file) => media(new URL(file, url).href, { domSource: 'video' })),
    0,
  );
  return tabId;
}
const stateOf = (tabId: number) => buildTabState(tabId, store, DEFAULT_SETTINGS);

describe('buildLibrary', () => {
  it('lists the media of open pages, and of those that their tabs showed before', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    store.updatePage(tab, {
      meta: { siteName: 'School', author: null, publisher: null, license: null, licenseUrl: null },
    });
    await show('https://school.test/two', ['two.mp4'], { tab });
    await show('https://private.test/', ['three.mp4'], { incognito: true });
    expect(buildLibrary(store)).toMatchObject([
      { filename: 'two.mp4', earlier: false, incognito: false, siteName: null },
      { filename: 'one.mp4', earlier: true, incognito: false, siteName: 'School' },
      { filename: 'three.mp4', earlier: false, incognito: true },
    ]);
  });
});

describe('buildTabState', () => {
  it('shows nothing of a page that the tab has left', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    expect(await stateOf(tab)).toMatchObject({ scanned: false, records: [{}] });
    store.updatePage(tab, { scanned: true });
    // It is loaded again, or another page follows whose address MediaGrab cannot see.
    store.leavePage(tab, store.get(tab)?.documentId ?? null);
    expect(await stateOf(tab)).toMatchObject({ scanned: false, records: [] });
  });

  it('says whether there is something to save on other pages of the site, or elsewhere', async () => {
    const tab = await show('https://school.test/one', ['one.mp4']);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: null });
    const other = await show('https://films.test/', ['film.mp4']);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'other' });
    await show('https://school.test/two', [], { tab });
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'site' });
    expect(await stateOf(other)).toMatchObject({ elsewhere: 'other' });
  });

  it('does not mention pictures, what the user hid, and private windows', async () => {
    const tab = await show('https://school.test/one', []);
    await show('https://school.test/photos', ['photo.jpg']);
    await show('https://school.test/private', ['private.mp4'], { incognito: true });
    const hidden = await show('https://school.test/hidden', ['hidden.mp4']);
    const ids = store.records(hidden).map((record) => record.id);
    store.setHidden(hidden, ids, true);
    expect(await stateOf(tab)).toMatchObject({ incognito: false, elsewhere: null });
    store.setHidden(hidden, ids, false);
    expect(await stateOf(tab)).toMatchObject({ elsewhere: 'site' });
  });
});
