// @vitest-environment happy-dom
// @vitest-environment-options {"url": "https://site.test/articles/page.html"}
import { beforeEach, describe, expect, it } from 'vitest';
import { contentShadowRootGetter, parseSrcset, playingOf, scanRoot, shadowRootsIn } from './scan';

const BASE = 'https://site.test/articles/page.html';

function setBody(html: string): void {
  document.body.innerHTML = html;
}

function scan() {
  return scanRoot(document, BASE);
}

/** Lets an image finish loading (happy-dom loads none). */
function load(image: Element | null | undefined, width: number, height: number): void {
  Object.defineProperties(image, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: width, configurable: true },
    naturalHeight: { value: height, configurable: true },
  });
}

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('parseSrcset', () => {
  it('parses width and density descriptors and resolves URLs', () => {
    expect(parseSrcset('small.jpg 480w, /img/large.jpg 1280w', BASE)).toEqual([
      { url: 'https://site.test/articles/small.jpg', width: 480, density: null, mime: null },
      { url: 'https://site.test/img/large.jpg', width: 1280, density: null, mime: null },
    ]);
    expect(parseSrcset('a.png 1x, b.png 2x', BASE).map((c) => c.density)).toEqual([1, 2]);
  });

  it('keeps commas that are part of a URL', () => {
    expect(parseSrcset('https://cdn.test/w_400,h_300/p.jpg 400w', BASE)[0]?.url).toBe(
      'https://cdn.test/w_400,h_300/p.jpg',
    );
  });

  it('ignores empty and malformed input', () => {
    expect(parseSrcset('', BASE)).toEqual([]);
    expect(parseSrcset(' , ', BASE)).toEqual([]);
  });
});

describe('scanRoot', () => {
  it('reports a video element with its poster and title', () => {
    setBody('<video src="/media/clip.mp4" poster="poster.jpg" title="Launch clip"></video>');
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://site.test/media/clip.mp4',
        source: 'video',
        thumbnailUrl: 'https://site.test/articles/poster.jpg',
        title: 'Launch clip',
        ad: false,
      }),
    ]);
  });

  it('reports each <source> of a media element with its declared type', () => {
    setBody(
      '<video><source src="a.webm" type="video/webm"><source src="a.mp4" type="video/mp4"></video>',
    );
    expect(scan().map((item) => [item.url, item.source, item.mime])).toEqual([
      ['https://site.test/articles/a.webm', 'video', 'video/webm'],
      ['https://site.test/articles/a.mp4', 'video', 'video/mp4'],
    ]);
  });

  describe('the size of the picture of several sources', () => {
    const facts = () =>
      scan().map(({ url, width, height, duration }) => [url.slice(18), width, height, duration]);
    /** Lets the video load one of its sources: a minute in Full HD. */
    const loadSource = (url: string) =>
      Object.defineProperties(document.querySelector('video'), {
        currentSrc: { value: url },
        videoWidth: { value: 1920 },
        videoHeight: { value: 1080 },
        duration: { value: 60 },
      });

    it('is only that of the loaded one if they are qualities, in the same format', () => {
      setBody(`<video>
        <source src="/talk-large.mp4">
        <source src="/talk-small.mp4" data-width="854" data-height="480">
        <source src="/talk-tiny.mp4">
      </video>`);
      expect(facts()).toEqual([
        ['talk-large.mp4', null, null, null],
        ['talk-small.mp4', 854, 480, null],
        ['talk-tiny.mp4', null, null, null],
      ]);
      loadSource('https://site.test/talk-large.mp4');
      expect(facts()).toEqual([
        ['talk-large.mp4', 1920, 1080, 60],
        ['talk-small.mp4', 854, 480, 60],
        ['talk-tiny.mp4', null, null, 60],
      ]);
    });

    it('is that of the loaded one for all of them if each has a format of its own', () => {
      setBody(`<video>
        <source src="/talk?as=webm" type='video/webm; codecs="vp9"'>
        <source src="/talk.mp4">
      </video>`);
      loadSource('https://site.test/talk?as=webm');
      expect(facts()).toEqual([
        ['talk?as=webm', 1920, 1080, 60],
        ['talk.mp4', 1920, 1080, 60],
      ]);
    });

    it('is not that of a stream for the file that stands in for it', () => {
      setBody('<video><source src="/fallback.mp4"></video>');
      loadSource('blob:https://site.test/1');
      expect(facts().slice(1)).toEqual([['fallback.mp4', null, null, null]]);
    });
  });

  describe('a player that plays something else than its sources', () => {
    /** The last part of each address, where it was found, its title, and whether an element plays it. */
    const found = () =>
      scan().map(({ url, source, title, element }) => [
        url.split('/').at(-1),
        source,
        title,
        element != null,
      ]);
    const player = (src: string, inside: string) =>
      setBody(`<video controls title="Lesson 2" src="${src}">${inside}</video>`);
    const FILE = '<source src="/lesson-1.mp4" type="video/mp4">';
    const STREAM = '<source src="/lesson-1.m3u8" type="application/x-mpegURL">';

    it('is not said to play them once it was given another file', () => {
      player('/lesson-2.mp4', FILE);
      expect(found()).toEqual([
        ['lesson-2.mp4', 'video', 'Lesson 2', true],
        ['lesson-1.mp4', 'lazy', null, false],
      ]);
    });

    it('still offers all of them when it was given one of them, from any time on', () => {
      player('/lesson.webm#t=30', '<source src="/lesson.mp4"><source src="/lesson.webm">');
      expect(found()).toEqual([
        ['lesson.mp4', 'video', 'Lesson 2', true],
        ['lesson.webm', 'video', 'Lesson 2', true],
      ]);
    });

    it('plays the stream among them when a script feeds it, with the file for other browsers', () => {
      player('blob:https://site.test/1', STREAM + FILE);
      // The stream has the title of the player, for as long as it is known to be its own. Nothing
      // ties the file to a player: it needs the title itself, to be saved under that name.
      expect(found()).toEqual([
        ['1', 'video', 'Lesson 2', true],
        ['lesson-1.m3u8', 'source', null, true],
        ['lesson-1.mp4', 'source', 'Lesson 2', true],
      ]);
    });

    it('may play anything when only files are named there', () => {
      player('blob:https://site.test/1', FILE);
      expect(found()).toEqual([
        ['1', 'video', 'Lesson 2', true],
        ['lesson-1.mp4', 'lazy', null, false],
      ]);
    });

    it('keeps addresses for later in several attributes, which may hold other things too', () => {
      const later = (attributes: string) => {
        setBody(`<video controls width="640" height="360"><source ${attributes}></video>`);
        return found();
      };
      expect(later('data-lazy-src="/clip.mp4"')).toEqual([['clip.mp4', 'video', null, true]]);
      expect(later('data-src="/clips/4711"')).toEqual([['4711', 'video', null, true]]);
      expect(later('data-original="4711"')).toEqual([['page.html', 'video', null, true]]);
    });

    it('is known by the stream that it names for later', () => {
      setBody('<video controls data-src="/lesson-1.m3u8" src="blob:https://site.test/1"></video>');
      expect(found()).toEqual([
        ['1', 'video', null, true],
        ['lesson-1.m3u8', 'source', null, true],
      ]);
    });
  });

  it('reports audio elements as audio', () => {
    setBody('<audio src="song.mp3"></audio>');
    expect(scan()[0]).toMatchObject({
      source: 'audio',
      url: 'https://site.test/articles/song.mp3',
    });
  });

  it('reports images with their srcset candidates as variants', () => {
    setBody(
      '<img src="p-480.jpg" srcset="p-480.jpg 480w, p-1600.jpg 1600w" alt="Harbour at dusk">',
    );
    const [image] = scan();
    expect(image).toMatchObject({ source: 'img', title: 'Harbour at dusk' });
    expect(image?.variants.map((variant) => variant.width)).toEqual([480, 1600]);
  });

  it('includes <picture> sources with their formats', () => {
    setBody(
      '<picture><source type="image/avif" srcset="hero.avif 1200w"><img src="hero.jpg" alt="Hero"></picture>',
    );
    const [image] = scan();
    expect(image?.variants).toContainEqual({
      url: 'https://site.test/articles/hero.avif',
      width: 1200,
      density: null,
      mime: 'image/avif',
    });
  });

  it('uses the real URL of lazy-loaded images instead of the placeholder', () => {
    setBody(
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/photos/real.jpg" alt="Lazy">',
    );
    load(document.querySelector('img'), 1, 1);
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://site.test/photos/real.jpg',
        source: 'lazy',
        // The placeholder is 1x1. The size of the photo is not known yet.
        width: null,
        height: null,
      }),
    ]);
  });

  it('reports lazy-loaded images that are only named as candidates', () => {
    setBody(`
      <img src="/blank.gif" data-srcset="/quay.jpg 1x, /quay@2x.jpg 2x">
      <img srcset="data:image/gif;base64,R0lGODlhAQABAAAAACw="
        data-srcset="/pier-400.jpg 400w, /pier-800.jpg 800w">
    `);
    for (const image of document.querySelectorAll('img')) load(image, 1, 1);
    expect(
      scan().map(({ source, width, height, variants }) => ({
        source,
        size: [width, height],
        candidates: variants.map((variant) => variant.url),
      })),
    ).toEqual([
      {
        source: 'lazy',
        size: [null, null],
        candidates: ['https://site.test/quay.jpg', 'https://site.test/quay@2x.jpg'],
      },
      {
        source: 'lazy',
        size: [null, null],
        candidates: ['https://site.test/pier-400.jpg', 'https://site.test/pier-800.jpg'],
      },
    ]);
  });

  it('reports a lazy-loaded picture once, with all that its sources name for later', () => {
    setBody(`
      <picture>
        <source type="image/avif" data-srcset="/quay.avif 1200w">
        <img src="/blank.gif" data-src="/quay.jpg" alt="Quay">
      </picture>
      <picture>
        <source type="image/webp" data-srcset="/pier.webp">
        <img alt="Pier">
      </picture>
    `);
    const found = scan().map(({ url, source, title, variants }) => ({
      url,
      source,
      title,
      candidates: variants.map((variant) => [variant.url, variant.mime]),
    }));
    expect(found).toEqual([
      {
        url: 'https://site.test/quay.jpg',
        source: 'lazy',
        title: 'Quay',
        candidates: [['https://site.test/quay.avif', 'image/avif']],
      },
      {
        url: 'https://site.test/pier.webp',
        source: 'lazy',
        title: 'Pier',
        candidates: [['https://site.test/pier.webp', 'image/webp']],
      },
    ]);
  });

  it('reports a video whose sources are named for later as it will be once it loads', () => {
    const player = (attribute: string) => `
      <video controls title="Tour">
        <source ${attribute}="/tour.webm" type="video/webm">
        <source ${attribute}="/tour.mp4" type="video/mp4">
      </video>`;
    const found = () =>
      scan().map(({ url, source, mime, title, player }) => [url, source, mime, title, player]);
    setBody(player('src'));
    const loaded = found();
    expect(loaded).toHaveLength(2);
    setBody(player('data-src'));
    expect(found()).toEqual(loaded);
  });

  it('does not say that a video plays a source for later while it has something else', () => {
    setBody('<video src="/now.mp4"><source data-src="/later.mp4"><img src="/old.jpg"></video>');
    expect(scan().map(({ url, source }) => [url, source])).toEqual([
      ['https://site.test/now.mp4', 'video'],
      ['https://site.test/later.mp4', 'lazy'],
      ['https://site.test/old.jpg', 'img'],
    ]);
    const video = document.querySelector('video') as HTMLVideoElement;
    expect(playingOf(video, BASE).addresses).toEqual(['https://site.test/now.mp4']);
  });

  it('waits for the real size of images that are declared as tracking pixels', () => {
    // Pages also declare square photos as 1x1, to reserve room for them.
    setBody(
      '<img src="/visit?id=7" width="1" height="1"><img src="/photo.jpg" width="1" height="1">',
    );
    const [pixel, photo] = document.querySelectorAll('img');
    expect(scan()).toEqual([]);
    // Blocked: it never gets a size.
    load(pixel, 0, 0);
    load(photo, 800, 800);
    expect(scan()).toEqual([
      expect.objectContaining({ url: 'https://site.test/photo.jpg', width: 800, height: 800 }),
    ]);
  });

  it('reports subtitle tracks with kind, language and label', () => {
    setBody(
      '<video src="v.mp4"><track kind="subtitles" src="en.vtt" srclang="en" label="English"></video>',
    );
    expect(scan().find((item) => item.source === 'track')).toMatchObject({
      url: 'https://site.test/articles/en.vtt',
      track: { kind: 'subtitles', language: 'en', label: 'English' },
    });
  });

  it('says which media element subtitles belong to', () => {
    setBody(`
      <video src="one.mp4"><track src="one.vtt"></video>
      <video src="two.mp4"><track src="two.vtt"></video>`);
    const elementOf = (name: string) => scan().find((item) => item.url.endsWith(name))?.element;
    expect(elementOf('one.vtt')).toBe(elementOf('one.mp4'));
    expect(elementOf('two.vtt')).toBe(elementOf('two.mp4'));
    expect(elementOf('one.mp4')).not.toBe(elementOf('two.mp4'));
  });

  it('notices videos that play as previews do', () => {
    setBody(`
      <video src="cover.mp4" autoplay muted loop></video>
      <a href="/lesson"><video src="teaser.mp4" muted></video></a>
      <video src="lesson.mp4" controls muted loop></video>
      <video src="loud.mp4" loop></video>
      <video src="quiet.mp4" muted></video>
      <img src="photo.jpg">`);
    const previews = scan().map((item) => [item.url.split('/').at(-1), item.preview]);
    expect(Object.fromEntries(previews)).toEqual({
      'cover.mp4': true,
      'teaser.mp4': true,
      'lesson.mp4': false,
      'loud.mp4': false,
      'quiet.mp4': false,
      'photo.jpg': null,
    });
  });

  it('reports direct media links and ignores ordinary links', () => {
    setBody('<a href="/files/talk.mp3">Conference talk (MP3)</a><a href="/about">About</a>');
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://site.test/files/talk.mp3',
        source: 'link',
        title: 'Conference talk (MP3)',
      }),
    ]);
  });

  it('ignores links to pages about a file, which only look like files', () => {
    setBody(`
      <a href="/wiki/File:Bird.webm">Bird.webm</a>
      <a href="/wiki/Datei:V%C3%B6gel.ogg">Vögel</a>
      <a href="/wiki/Special:WhatLinksHere/File:Bird.webm">What links here</a>
      <a href="/wiki/Special:GlobalUsage/Bird.webm">More global usage</a>
      <a href="/wiki/Commons:Picture_of_the_Year/2016/Bird.webm">Picture of the year</a>
      <a href="https://github.com/user/repo/blob/main/demo.mp4">demo.mp4</a>
      <a href="https://gitlab.com/group/repo/-/blob/main/demo.mp4">demo.mp4</a>
      <a href="/wiki/File:Photo.jpg"><img src="/thumbs/photo.jpg" alt="Photo"></a>`);
    expect(scan()).toEqual([
      // The image is not the thumbnail of a larger one: its link leads to a page.
      expect.objectContaining({ source: 'img', thumbnailOf: null }),
    ]);
  });

  it('keeps links to files whose names have a colon or whose folders are called blob', () => {
    setBody(`
      <a href="/clips/2026-12-22T10:30:00.mp4">Morning</a>
      <a href="/clips/Interview:%20Part%201.mp4">Interview</a>
      <a href="/clips/lesson:intro.mp4">Introduction</a>
      <a href="/clips/Lesson:intro.mp4">Introduction</a>
      <a href="/wiki/Special:Redirect/file/Bird.webm">Bird</a>
      <a href="/wiki/Special:FilePath/Bird.ogg">Bird</a>
      <a href="https://github.com/user/repo/blob/main/demo.mp4?raw=true">Demo</a>
      <a href="https://media.site.test/blob/demo.mp4">Demo</a>`);
    expect(scan()).toHaveLength(8);
  });

  it.each([
    'here',
    'Click here',
    'MP4',
    'WebM (12.5 MB)',
    '316.9M',
    'Download',
    'Download the video',
    'download 1 file',
    'Original file',
    'Download MP4 (720p)',
    '▶',
    // As archive.org labels its files.
    'H.264 download',
    'CINEPACK download',
    '512Kb MPEG4',
    '64Kbps MP3',
    'VBR MP3',
    'Ogg Vorbis',
  ])('does not take the link text "%s" for a title', (text) => {
    setBody(`<a href="/files/talk.mp4">${text}</a>`);
    expect(scan()[0]?.title).toBeNull();
    setBody(`<a href="/files/talk.mp4" title="${text}">1 file</a>`);
    expect(scan()[0]?.title).toBeNull();
  });

  it.each(['Video 1', 'Download Big Buck Bunny', 'Lesson 2: Files', 'Übung', '東京'])(
    'keeps the link text "%s" as the title',
    (text) => {
      setBody(`<a href="/files/talk.mp4">${text}</a>`);
      expect(scan()[0]?.title).toBe(text);
    },
  );

  it('leaves out the word "download" at the end of a link text', () => {
    // As archive.org writes it for screen readers.
    setBody('<a href="/files/1.mp3">1 Laying Plans <span class="sr-only">download</span></a>');
    expect(scan()[0]?.title).toBe('1 Laying Plans');
  });

  it('prefers a tooltip to a link text that says nothing about the file', () => {
    setBody('<a href="/files/talk.mp4" title="Opening talk">Download</a>');
    expect(scan()[0]?.title).toBe('Opening talk');
  });

  it('marks a linked thumbnail as a thumbnail of the larger image', () => {
    setBody('<a href="/full/photo.jpg"><img src="/thumbs/photo.jpg" alt="Photo"></a>');
    const items = scan();
    expect(items.find((item) => item.source === 'img')).toMatchObject({
      thumbnailOf: 'https://site.test/full/photo.jpg',
    });
    expect(items.find((item) => item.source === 'link')).toMatchObject({
      thumbnailUrl: 'https://site.test/thumbs/photo.jpg',
    });
  });

  it('flags media inside advertisement containers', () => {
    setBody('<div class="sidebar ad-slot"><div><video src="promo.mp4"></video></div></div>');
    expect(scan()[0]?.ad).toBe(true);
  });

  it('does not flag words that merely contain "ad"', () => {
    setBody('<div class="header-download badge"><video src="clip.mp4"></video></div>');
    expect(scan()[0]?.ad).toBe(false);
  });

  it('does not take a page without advertisements, or a player that may show some, for one', () => {
    for (const word of ['no-ads', 'ad-free', 'ads-disabled', 'ad-created']) {
      setBody(`<div class="player ${word}"><video src="clip.mp4"></video></div>`);
      expect(scan()[0]?.ad, word).toBe(false);
    }
    setBody('<div class="player ad-created ad-showing"><video src="clip.mp4"></video></div>');
    expect(scan()[0]?.ad).toBe(true);
  });

  it('reports Media Source playback (blob: URLs) so it can be explained', () => {
    setBody('<video src="blob:https://site.test/2f0c4b2e-1111-4a3b-9c1d-0123456789ab"></video>');
    expect(scan()[0]?.url.startsWith('blob:')).toBe(true);
  });

  it('reports Open Graph video metadata', () => {
    document.head.innerHTML =
      '<meta property="og:video" content="https://cdn.site.test/share.mp4"><meta property="og:video:type" content="video/mp4">';
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://cdn.site.test/share.mp4',
        source: 'meta',
        mime: 'video/mp4',
      }),
    ]);
  });

  it('reports embedded media', () => {
    setBody('<embed src="/legacy/movie.mp4" type="video/mp4">');
    expect(scan()[0]).toMatchObject({ source: 'embed', mime: 'video/mp4' });
  });

  it('reports each URL once per scan', () => {
    setBody('<video src="same.mp4"></video><a href="same.mp4">same</a>');
    expect(scan().filter((item) => item.url.endsWith('same.mp4'))).toHaveLength(1);
  });
});

describe('shadow DOM', () => {
  it('finds media in open shadow roots, including nested ones', () => {
    setBody('<course-player title="Lesson 3: Pricing"></course-player>');
    const host = document.querySelector('course-player') as HTMLElement;
    const outer = host.attachShadow({ mode: 'open' });
    outer.innerHTML = '<div class="frame"><inner-video></inner-video></div>';
    const inner = (outer.querySelector('inner-video') as HTMLElement).attachShadow({
      mode: 'open',
    });
    inner.innerHTML = '<video src="/media/lesson-3.mp4"></video>';

    expect(shadowRootsIn(document, (element) => element.shadowRoot)).toHaveLength(2);
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://site.test/media/lesson-3.mp4',
        source: 'video',
        // The <video> has no title of its own: the player component's title is used.
        title: 'Lesson 3: Pricing',
      }),
    ]);
  });

  it('finds media in closed shadow roots through the content-script API', () => {
    setBody('<locked-player></locked-player><div id="plain"></div>');
    const closedRoots = new Map<Element, ShadowRoot>();
    const host = document.querySelector('locked-player') as HTMLElement;
    const root = host.attachShadow({ mode: 'closed' });
    closedRoots.set(host, root);
    root.innerHTML = '<audio src="/media/episode.mp3"></audio>';
    // Closed roots on ordinary elements are not looked up (cost on large pages).
    const plain = document.getElementById('plain') as HTMLElement;
    const plainRoot = plain.attachShadow({ mode: 'closed' });
    closedRoots.set(plain, plainRoot);
    plainRoot.innerHTML = '<video src="/media/hidden.mp4"></video>';

    const scope = globalThis as { chrome?: unknown };
    const previous = scope.chrome;
    scope.chrome = {
      dom: { openOrClosedShadowRoot: (element: Element) => closedRoots.get(element) ?? null },
    };
    try {
      expect(
        scanRoot(document, BASE, undefined, contentShadowRootGetter()).map((i) => i.url),
      ).toEqual(['https://site.test/media/episode.mp3']);
      // Without the API, closed roots stay closed.
      expect(scan()).toEqual([]);
    } finally {
      scope.chrome = previous;
    }
  });
});

describe('players', () => {
  it('reports recognised embedded players with their frame title', () => {
    setBody(`
      <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Welcome to the course"
        allow="accelerometer; autoplay; encrypted-media; picture-in-picture"></iframe>
      <iframe src="https://player.vimeo.com/video/76979871?h=8272103f6e"></iframe>`);
    expect(scan()).toEqual([
      expect.objectContaining({
        url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
        source: 'iframe',
        title: 'Welcome to the course',
        player: { started: null, encrypted: false, mediaSource: false, audio: false },
      }),
      expect.objectContaining({ url: 'https://player.vimeo.com/video/76979871?h=8272103f6e' }),
    ]);
  });

  it('reports unknown frames only when they ask for player features', () => {
    setBody(`
      <iframe src="https://video.example.test/e/42" allow="autoplay; encrypted-media"></iframe>
      <iframe src="https://maps.example.test/embed?pb=1" allowfullscreen></iframe>
      <iframe src="https://chat.example.test/widget" allow="microphone"></iframe>
      <iframe srcdoc="<p>inline</p>"></iframe>`);
    expect(scan().map((found) => found.url)).toEqual(['https://video.example.test/e/42']);
  });

  it('gives no title to players that share an address when their frames have different ones', () => {
    const titles = (...frames: Array<[src: string, title: string]>) => {
      setBody(
        frames
          .map(
            ([src, title]) =>
              `<iframe src="${src}" title="${title}" allow="autoplay; encrypted-media"></iframe>`,
          )
          .join(''),
      );
      return scan().map(({ title }) => title);
    };
    const player = 'https://video.example.test/player.html';
    expect(titles([`${player}#1`, 'Lesson 1'], [`${player}#2`, 'Lesson 2'])).toEqual([null, null]);
    expect(titles([player, 'Lesson 1'], [`${player}?id=2`, 'Lesson 2'])).toEqual([
      'Lesson 1',
      'Lesson 2',
    ]);
    expect(titles([player, 'Video player'], [`${player}#2`, 'Video player'])).toEqual([
      'Video player',
      'Video player',
    ]);
  });

  it('reports a video element without a file as a player that has not started', () => {
    setBody('<video controls title="Lesson 2"></video><video></video><audio></audio>');
    const found = scan();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      url: 'https://site.test/articles/page.html',
      source: 'video',
      title: 'Lesson 2',
      player: { started: false, encrypted: false, mediaSource: false, audio: false },
    });
    expect(found[0]?.element).toMatch(/^m\d+$/);
  });

  it('keeps several players on one page apart', () => {
    setBody('<video controls></video><video controls></video>');
    const elements = scan().map((found) => found.element);
    expect(new Set(elements).size).toBe(2);
  });

  it('reports a media file and no player once the element has a source', () => {
    setBody('<video controls src="/media/lesson.mp4"></video>');
    expect(scan()).toEqual([
      expect.objectContaining({ url: 'https://site.test/media/lesson.mp4', player: null }),
    ]);
  });
});

describe('playingOf', () => {
  const video = () => document.querySelector('video') as HTMLVideoElement;

  it('collects the identifiers a page puts around a player, and nothing else', () => {
    setBody('<course-player data-asset="b7Kq02mZxW9sLessonOne" title="A private title">');
    const root = document.querySelector('course-player')!.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<div class="frame"><video src="blob:https://site.test/1" poster="https://image.test/c3Rt81nYvU6pPosterImage/thumb.jpg?width=640"></video></div>';
    const player = root.querySelector('video') as HTMLVideoElement;
    const playing = playingOf(player, BASE);
    expect(playing).toMatchObject({
      addresses: ['blob:https://site.test/1'],
      offered: [],
      mediaSource: true,
    });
    expect(playing.identifiers.sort()).toEqual([
      'b7Kq02mZxW9sLessonOne',
      'c3Rt81nYvU6pPosterImage',
    ]);
  });

  it('tells files from streams, and an element without either', () => {
    setBody('<video><source src="a.webm"><source src="a.mp4"></video>');
    expect(playingOf(video(), BASE)).toMatchObject({
      addresses: ['https://site.test/articles/a.webm', 'https://site.test/articles/a.mp4'],
      mediaSource: false,
    });
    setBody('<video controls></video>');
    expect(playingOf(video(), BASE)).toMatchObject({ addresses: [], mediaSource: false });
  });

  it('recognises a source that is given as an object, and the next one', () => {
    setBody('<video controls></video>');
    const show = (source: object) => {
      Object.defineProperty(video(), 'srcObject', { value: source, configurable: true });
      return playingOf(video(), BASE);
    };
    const [one, two] = [{}, {}];
    const first = show(one);
    expect(first).toMatchObject({ mediaSource: true });
    expect(show(one).addresses).toEqual(first.addresses);
    expect(show(two).addresses).not.toEqual(first.addresses);
  });

  it('says what else the page names for an element', () => {
    setBody(`<video src="/lesson-2.mp4" data-src="/later.mp4">
      <source src="/lesson-1.m3u8"><source src="/live" type="application/x-mpegURL">
      <source src="/lesson-1.mp4"></video>`);
    expect(playingOf(video(), BASE)).toMatchObject({
      addresses: ['https://site.test/lesson-2.mp4'],
      offered: [
        { url: 'https://site.test/lesson-1.m3u8', playlist: true },
        { url: 'https://site.test/live', playlist: true },
        { url: 'https://site.test/lesson-1.mp4', playlist: false },
        { url: 'https://site.test/later.mp4', playlist: false },
      ],
      mediaSource: false,
    });
    // An object comes before all addresses.
    Object.defineProperty(video(), 'srcObject', { value: {}, configurable: true });
    const { addresses, offered, mediaSource } = playingOf(video(), BASE);
    expect([addresses.length, offered.length, mediaSource]).toEqual([1, 4, true]);
  });
});
