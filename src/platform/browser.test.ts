import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserVersions } from './browser';

function withBrands(brands: Array<{ brand: string; version: string }> | undefined, userAgent = '') {
  vi.stubGlobal('navigator', { userAgentData: brands ? { brands } : undefined, userAgent });
}

describe('browserVersions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists brands with major versions only and drops placeholder brands', async () => {
    withBrands([
      { brand: 'Not)A;Brand', version: '99' },
      { brand: 'Chromium', version: '158' },
      { brand: 'Microsoft Edge', version: '158' },
    ]);
    expect(await browserVersions()).toEqual(['Chromium 158', 'Microsoft Edge 158']);
  });

  it('reads the Firefox major version when brands are not available', async () => {
    withBrands(undefined, 'Mozilla/5.0 (Windows NT 10.0; rv:150.0) Gecko/20100101 Firefox/150.0');
    expect(await browserVersions()).toEqual(['Firefox 150']);
  });
});
