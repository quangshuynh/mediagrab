import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ext, type Browser } from '../platform/browser';
import { clickedOn, syncMenu, updateMenu } from './menu';

type Item = Browser.contextMenus.CreateProperties;
let items: Item[];
let timesMade: number;
let lastError: { message: string } | undefined;

beforeEach(() => {
  fakeBrowser.reset();
  items = [];
  timesMade = 0;
  lastError = undefined;
  Object.assign(ext, {
    contextMenus: {
      removeAll: (done: () => void) => {
        items = [];
        timesMade += 1;
        done();
      },
      create: (item: Item, done: () => void) => {
        // The browser refuses an item that it has already.
        if (items.some(({ id }) => id === item.id)) lastError = { message: 'duplicate id' };
        else items.push(item);
        done();
        return item.id;
      },
    },
  });
  Object.defineProperty(ext.runtime, 'lastError', { configurable: true, get: () => lastError });
});

const item = (context: string) =>
  items.find(({ contexts }) => (contexts as string[]).includes(context));

/** As the browser compares: `*` stands for anything, all else for itself. */
const matches = (patterns: string[] | undefined, address: string) =>
  (patterns ?? []).some((pattern) =>
    new RegExp(`^${pattern.replace(/[.?+^$()[\]{}|\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(
      address,
    ),
  );

describe('syncMenu', () => {
  it('offers to save media, and links to media files', async () => {
    await syncMenu(true);
    expect(items).toHaveLength(2);
    for (const context of ['video', 'audio', 'image']) {
      expect(item(context)?.title).toBe('Save with MediaGrab');
    }
    const links = item('link')?.targetUrlPatterns;
    for (const address of [
      'https://cdn.test/films/clip.mp4',
      'https://cdn.test/clip.MP4?download=1',
      'http://cdn.test/live/master.m3u8?token=a',
      'https://cdn.test/song.flac',
      'https://cdn.test/photo.jpeg',
    ]) {
      expect(matches(links, address), address).toBe(true);
    }
    for (const address of [
      'https://site.test/watch?v=1',
      'https://site.test/clip.mp4.html',
      'https://site.test/src/main.ts',
      'https://site.test/file.zip',
    ]) {
      expect(matches(links, address), address).toBe(false);
    }
  });

  it('leaves the pages of the browser alone', async () => {
    await syncMenu(true);
    for (const { documentUrlPatterns } of items) {
      expect(documentUrlPatterns).toEqual(['http://*/*', 'https://*/*']);
    }
  });

  it('can be made again, and taken away', async () => {
    await syncMenu(true);
    await syncMenu(true);
    expect(items).toHaveLength(2);
    await syncMenu(false);
    expect(items).toEqual([]);
  });

  it('tells when the browser refuses', async () => {
    lastError = { message: 'not now' };
    await expect(syncMenu(true)).rejects.toThrow('not now');
  });
});

describe('updateMenu', () => {
  it('makes the items once in each session of the browser', async () => {
    // Each time the worker starts, it asks for them.
    for (const _ of [1, 2, 3]) await updateMenu(true);
    expect(items).toHaveLength(2);
    expect(timesMade).toBe(1);
    // The browser was started again, perhaps with a new version of MediaGrab.
    await ext.storage.session.clear();
    await updateMenu(true);
    expect(timesMade).toBe(2);
  });

  it('follows the setting, also when it was changed while the worker was stopped', async () => {
    await updateMenu(true);
    await updateMenu(false);
    expect(items).toEqual([]);
    await updateMenu(false);
    expect(timesMade).toBe(2);
    await updateMenu(true);
    expect(items).toHaveLength(2);
  });

  it('tries again when the browser had refused', async () => {
    lastError = { message: 'not now' };
    await expect(updateMenu(true)).rejects.toThrow('not now');
    lastError = undefined;
    await updateMenu(true);
    expect(items).toHaveLength(2);
  });
});

describe('clickedOn', () => {
  const click = async (
    context: 'video' | 'image' | 'link',
    info: Partial<Browser.contextMenus.OnClickData>,
  ) => {
    await syncMenu(true);
    return clickedOn({
      menuItemId: item(context)?.id ?? '',
      editable: false,
      pageUrl: 'https://site.test/',
      ...info,
    });
  };

  it('knows a media element, and the frame it is in', async () => {
    expect(
      await click('video', { mediaType: 'video', srcUrl: 'blob:https://site.test/1' }),
    ).toEqual({ kind: 'video', url: 'blob:https://site.test/1', frameUrl: null });
    // It plays from an object, and has no address.
    expect(
      await click('video', {
        mediaType: 'video',
        srcUrl: '',
        frameId: 4,
        frameUrl: 'https://player.test/',
      }),
    ).toEqual({ kind: 'video', url: null, frameUrl: 'https://player.test/' });
  });

  it('tells a picture from the link around it', async () => {
    const both = {
      mediaType: 'image',
      srcUrl: 'https://site.test/small.jpg',
      linkUrl: 'https://site.test/large.jpg',
    } as const;
    expect(await click('image', both)).toMatchObject({ kind: 'image', url: both.srcUrl });
    expect(await click('link', both)).toMatchObject({ kind: 'link', url: both.linkUrl });
  });

  it('ignores items it does not know', () => {
    const info = { menuItemId: 'other', editable: false, pageUrl: 'https://site.test/' };
    expect(clickedOn(info as Browser.contextMenus.OnClickData)).toBeNull();
  });
});
