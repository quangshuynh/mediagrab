// Addresses of the course's streams, as the video service in tests/server/serve.mjs wants them.
// Used by the course page and by the page of its player in a frame.
(function () {
  'use strict';

  const encode = (value) =>
    btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

  /**
   * As a site's own server would do it: a new token, valid for a while, for each request. What the
   * `options` in the address of a page mean is listed at the top of course.html.
   */
  function address(delivery, asset, options) {
    const number = (name, fallback) => Number(options.get(name) ?? fallback);
    const claims = {
      exp: Math.floor(Date.now() / 1000) + number('ttl', 3600),
      parts: number('parts', 0),
      page: options.has('restricted'),
      wait: number('slow', 0),
      run: options.get('run') ?? '',
      issued: performance.now(),
    };
    const name = options.has('named') ? `${asset}/${options.get('named')}` : asset;
    return `${delivery}/signed/${name}.m3u8?token=${encode({ typ: 'JWT' })}.${encode(claims)}.fixture`;
  }

  const assetOf = (lesson) => 'fixtureLesson' + String(lesson).padStart(7, '0');

  window.SignedStreams = { address, assetOf };
})();
