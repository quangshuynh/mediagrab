// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { describesFirstPage, extractPageMeta } from './page-meta';

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('extractPageMeta', () => {
  it('reads explicit site, author and licence declarations', () => {
    document.head.innerHTML = `
      <meta property="og:site_name" content="Open Footage">
      <meta name="author" content="Jane Doe">
      <link rel="license" href="https://creativecommons.org/licenses/by/4.0/">`;
    expect(extractPageMeta(document, 'https://site.test/')).toEqual({
      siteName: 'Open Footage',
      author: 'Jane Doe',
      publisher: null,
      license: null,
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    });
  });

  it('reads schema.org JSON-LD author, publisher and licence', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: 'Clip',
      author: { '@type': 'Person', name: 'Sam Lee' },
      publisher: { '@type': 'Organization', name: 'Example Studio' },
      license: 'https://creativecommons.org/publicdomain/zero/1.0/',
    })}</script>`;
    expect(extractPageMeta(document, 'https://site.test/')).toMatchObject({
      author: 'Sam Lee',
      publisher: 'Example Studio',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    });
  });

  it('reads JSON-LD inside @graph', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({
      '@graph': [{ '@type': 'WebPage' }, { '@type': 'ImageObject', creator: 'Ana Ruiz' }],
    })}</script>`;
    expect(extractPageMeta(document, 'https://site.test/').author).toBe('Ana Ruiz');
  });

  it('ignores malformed JSON-LD', () => {
    document.head.innerHTML = '<script type="application/ld+json">{not json</script>';
    expect(extractPageMeta(document, 'https://site.test/')).toEqual({
      siteName: null,
      author: null,
      publisher: null,
      license: null,
      licenseUrl: null,
    });
  });

  it('only accepts http(s) licence links', () => {
    document.head.innerHTML = '<link rel="license" href="javascript:alert(1)">';
    expect(extractPageMeta(document, 'https://site.test/').licenseUrl).toBeNull();
  });

  it('keeps a textual licence declaration', () => {
    document.head.innerHTML = '<meta name="dcterms.license" content="CC BY-SA 4.0">';
    expect(extractPageMeta(document, 'https://site.test/').license).toBe('CC BY-SA 4.0');
  });
});

describe('describesFirstPage', () => {
  const [first, now] = ['https://site.test/lesson-1?ref=mail', 'https://site.test/lesson-2'];
  const states = (...tags: string[]) => {
    document.head.innerHTML = tags.join('');
    return describesFirstPage(document, first, now);
  };
  const shared = (url: string) => `<meta property="og:url" content="${url}">`;
  const canonical = (url: string) => `<link rel="canonical" href="${url}">`;

  it('is so when the page still states the address that was loaded', () => {
    expect(states(shared('https://site.test/lesson-1'))).toBe(true);
    expect(states(canonical('/lesson-1'))).toBe(true);
  });

  it('is not known when it states another address, the present one, or none', () => {
    expect(states()).toBe(false);
    expect(states(shared('https://site.test/lesson-2'))).toBe(false);
    expect(states(shared('https://site.test/courses/7'))).toBe(false);
    expect(states(shared('https://site.test/lesson-1'), canonical('/lesson-2'))).toBe(false);
    expect(states(shared('not an address'))).toBe(false);
  });

  it('is not known when the address stated leaves out what tells the pages apart', () => {
    document.head.innerHTML = shared('https://site.test/course');
    const lesson = (number: number) => `https://site.test/course?lesson=${number}`;
    expect(describesFirstPage(document, lesson(1), lesson(2))).toBe(false);
    document.head.innerHTML = shared(lesson(1));
    expect(describesFirstPage(document, lesson(1), lesson(2))).toBe(true);
  });
});
