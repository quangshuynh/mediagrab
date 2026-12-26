// Minimal Media Source player used by the fixture pages. It behaves like the
// streaming players of real sites (hls.js, Mux, Vimeo): it fetches an HLS
// playlist with fetch(), downloads the fragmented MP4 segments itself and
// feeds them to the <video> element through a blob: URL, so the page never
// exposes the stream URL in the DOM.
(function () {
  'use strict';

  function resolveUrl(uri, base) {
    return new URL(uri, base).href;
  }

  async function text(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
    return response.text();
  }

  async function bytes(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
    return response.arrayBuffer();
  }

  function mediaPlaylist(body, base) {
    const lines = body.split(/\r?\n/);
    let init = null;
    const segments = [];
    for (const line of lines) {
      const map = /^#EXT-X-MAP:.*URI="([^"]+)"/.exec(line);
      if (map) init = resolveUrl(map[1], base);
      else if (line && !line.startsWith('#')) segments.push(resolveUrl(line, base));
    }
    return { init, segments };
  }

  function append(buffer, data) {
    return new Promise((resolve, reject) => {
      buffer.addEventListener('updateend', () => resolve(), { once: true });
      buffer.addEventListener('error', () => reject(new Error('append failed')), { once: true });
      buffer.appendBuffer(data);
    });
  }

  async function feed(source, mime, playlistUrl) {
    const playlist = mediaPlaylist(await text(playlistUrl), playlistUrl);
    const buffer = source.addSourceBuffer(mime);
    if (playlist.init) await append(buffer, await bytes(playlist.init));
    for (const segment of playlist.segments) await append(buffer, await bytes(segment));
  }

  /** Plays an HLS fMP4 master playlist (one video variant, one audio rendition). */
  async function playHls(video, masterUrl) {
    const master = await text(masterUrl);
    const audio = /#EXT-X-MEDIA:TYPE=AUDIO.*URI="([^"]+)"/.exec(master);
    const variant = master.split(/\r?\n/).find((line) => line && !line.startsWith('#'));
    if (!variant || !('MediaSource' in window)) return;
    const source = new MediaSource();
    video.src = URL.createObjectURL(source);
    await new Promise((resolve) => source.addEventListener('sourceopen', resolve, { once: true }));
    const jobs = [feed(source, 'video/mp4; codecs="avc1.640015"', resolveUrl(variant, masterUrl))];
    if (audio) jobs.push(feed(source, 'audio/mp4; codecs="mp4a.40.2"', resolveUrl(audio[1], masterUrl)));
    await Promise.all(jobs);
    if (source.readyState === 'open') source.endOfStream();
  }

  /**
   * Appends one segment after the other, each in the next higher quality while
   * there is one, `pause` ms after the one before.
   */
  async function climb(buffer, qualities, pause = 0) {
    let playlist = null;
    for (let step = 0; !playlist || step < playlist.segments.length; step++) {
      if (qualities[step]) {
        if (playlist && pause > 0) await new Promise((done) => setTimeout(done, pause));
        playlist = mediaPlaylist(await text(qualities[step].url), qualities[step].url);
        await append(buffer, await bytes(playlist.init));
      }
      await append(buffer, await bytes(playlist.segments[step]));
    }
  }

  /**
   * Plays an HLS fMP4 master playlist as adaptive players do: they begin with
   * the lowest quality and go up, and so request the playlist of each quality.
   * Some take hold of the element before they ask for the stream (`ahead`).
   */
  async function playAdaptive(video, masterUrl, { pause = 0, ahead = false } = {}) {
    const source = new MediaSource();
    const opened = new Promise((done) => source.addEventListener('sourceopen', done, { once: true }));
    if (ahead) video.src = URL.createObjectURL(source);
    const master = await text(masterUrl);
    const lines = master.split(/\r?\n/);
    const qualities = lines.flatMap((line, index) => {
      const codec = /^#EXT-X-STREAM-INF:.*CODECS="([^",]+)/.exec(line);
      return codec ? [{ codec: codec[1], url: resolveUrl(lines[index + 1], masterUrl) }] : [];
    });
    const audio = /#EXT-X-MEDIA:TYPE=AUDIO.*URI="([^"]+)"/.exec(master);
    if (!ahead) video.src = URL.createObjectURL(source);
    await opened;
    // Both buffers exist before either gets data: later the source takes no more of them.
    const highest = qualities[qualities.length - 1];
    const picture = source.addSourceBuffer(`video/mp4; codecs="${highest.codec}"`);
    const jobs = [climb(picture, qualities, pause)];
    if (audio) {
      const sound = source.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"');
      jobs.push(climb(sound, [{ url: resolveUrl(audio[1], masterUrl) }]));
    }
    await Promise.all(jobs);
    if (source.readyState === 'open') source.endOfStream();
  }

  window.MiniPlayer = { playHls, playAdaptive };
})();
