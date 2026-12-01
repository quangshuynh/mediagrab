// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { extractPageMeta } from './page-meta';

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
