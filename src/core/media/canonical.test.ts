import { describe, expect, it } from 'vitest';
import { canonicalKey, identifiersIn, playlistKey, playlistKeys, playlistNames } from './canonical';

describe('canonicalKey', () => {
  it('ignores fragments, default ports and host case', () => {
    expect(canonicalKey('HTTPS://CDN.Example.com:443/a.mp4#t=10')).toBe(
      'https://cdn.example.com/a.mp4',
    );
  });

  it('sorts query parameters so equivalent URLs collapse', () => {
    expect(canonicalKey('https://x.test/v.mp4?b=2&a=1')).toBe(
      canonicalKey('https://x.test/v.mp4?a=1&b=2'),
    );
  });

  it('drops tracking and cache-busting parameters', () => {
    expect(canonicalKey('https://x.test/v.mp4?utm_source=feed&_=1712&cb=9&id=4')).toBe(
      'https://x.test/v.mp4?id=4',
    );
  });

  it('drops byte-range parameters so range requests of one file collapse', () => {
    expect(canonicalKey('https://x.test/v.mp4?range=0-1000')).toBe(
      canonicalKey('https://x.test/v.mp4?range=1001-2000'),
    );
  });

  it('keeps meaningful parameters', () => {
    expect(canonicalKey('https://x.test/img?w=640')).not.toBe(
      canonicalKey('https://x.test/img?w=1280'),
    );
  });

  it('drops what signs an address or limits its life, which changes with every answer', () => {
    const signed = (query: string) => `https://cdn.test/course/lesson.mp4?id=4&${query}`;
    expect(
      canonicalKey(signed('Expires=1700000000&Signature=ab~&Key-Pair-Id=K1&Policy=e30_')),
    ).toBe('https://cdn.test/course/lesson.mp4?id=4');
    expect(
      canonicalKey(signed('X-Amz-Date=20260101T000000Z&X-Amz-Expires=300&X-Amz-Signature=ab')),
    ).toBe(canonicalKey(signed('hdnts=exp=1700000000~acl=/*~hmac=0a')));
  });

  it('keeps a signature where nothing else says which file is meant', () => {
    const download = (signature: string) => `https://site.test/download?signature=${signature}`;
    expect(canonicalKey(download('a'))).not.toBe(canonicalKey(download('b')));
  });

  it('keeps path case, which is significant on most servers', () => {
    expect(canonicalKey('https://x.test/A.png')).not.toBe(canonicalKey('https://x.test/a.png'));
  });

  it('hashes data URLs into a short stable key', () => {
    const key = canonicalKey('data:image/png;base64,iVBORw0KGgo=');
    expect(key).toMatch(/^data:image\/png#[0-9a-z]+$/);
    expect(canonicalKey('data:image/png;base64,iVBORw0KGgo=')).toBe(key);
  });

  it('keeps blob URLs as they are, since each one is unique', () => {
    expect(canonicalKey('blob:https://x.test/1234')).toBe('blob:https://x.test/1234');
  });
});

describe('playlistKey', () => {
  const id = 'OFkryqc401g53WhKij62sPNwodVhVASUVOH5uPZzFjx3oeudd9AEoC2IgrZ02bkMe9';
  const address = (host: string, path: string, query: string) =>
    `https://${host}/${path}/rendition.m3u8?${query}`;

  it('recognises a playlist by its identifier when host and signature change', () => {
    const first = address('a.fastly.test', id, 'cdn=fastly&expires=17&skid=1&signature=NmIzM2J');
    const second = address('b.edge.test', id, 'cdn=edge&expires=18&skid=1&signature=ZDkxOWM');
    expect(playlistKey(first)).toBe(playlistKey(second));
  });

  it('keeps every other parameter, which may name another video', () => {
    expect(playlistKey(address('a.test', id, 'video=1&token=x'))).not.toBe(
      playlistKey(address('a.test', id, 'video=2&token=x')),
    );
  });

  it('keeps the whole address when its path has no identifier', () => {
    const plain = (host: string, token: string) => address(host, 'hls/720p', `token=${token}`);
    expect(playlistKey(plain('a.test', 'x'))).toBe(canonicalKey(plain('a.test', 'x')));
    expect(playlistKey(plain('a.test', 'x'))).not.toBe(playlistKey(plain('b.test', 'x')));
    expect(playlistKey(plain('a.test', 'x'))).not.toBe(playlistKey(plain('a.test', 'y')));
  });

  it('looks past a signature that is a folder of the path', () => {
    const signed = (exp: number, hmac: string) =>
      `https://vod.test/exp=${exp}~acl=%2F${id}%2F*~hmac=${hmac}/${id}/playlist.m3u8?omit=av1`;
    expect(playlistKey(signed(17, 'aa'))).toBe(playlistKey(signed(18, 'bb')));
  });

  it('does not take long words for an identifier', () => {
    const words = (host: string) => address(host, 'introduction-to-photography', 'v=1');
    expect(playlistKey(words('a.test'))).not.toBe(playlistKey(words('b.test')));
  });
});

describe('playlistKeys', () => {
  const id = 'OFkryqc401g53WhKij62sPNwodVhVASUVOH5uPZzFjx3oeudd9AEoC2IgrZ02bkMe9';

  it('goes by the path alone where that tells the playlists of a stream apart', () => {
    const answer = (host: string, route: string) =>
      playlistKeys([
        `https://${host}/${id}low/rendition.m3u8?route=${route}`,
        `https://${host}/${id}high/rendition.m3u8?route=${route}`,
      ]);
    expect(new Set(answer('a.test', 'north'))).toHaveLength(2);
    expect(answer('a.test', 'north')).toEqual(answer('b.test', 'south'));
    expect(answer('a.test', 'north')[0]).toBe(
      playlistNames(`https://c.test/${id}low/rendition.m3u8?route=west`).path,
    );
  });

  it('counts the parameters where several playlists of a stream share a path', () => {
    const quality = (value: number) => `https://a.test/${id}/media.m3u8?quality=${value}`;
    const keys = playlistKeys([quality(720), quality(1080)]);
    expect(keys).toEqual([playlistKey(quality(720)), playlistKey(quality(1080))]);
    expect(new Set(keys)).toHaveLength(2);
  });

  it('counts the parameters of a playlist that stands alone', () => {
    // Nothing shows that the path, and not a parameter, names the video.
    const video = (value: number) => `https://a.test/${id}/media.m3u8?video=${value}`;
    expect(playlistKeys([video(1)])).toEqual([playlistKey(video(1))]);
    expect(playlistKeys([video(1)])).not.toEqual(playlistKeys([video(2)]));
  });

  it('knows a playlist that is offered from several networks', () => {
    const copy = (cdn: string) => `https://${cdn}.test/${id}/rendition.m3u8?cdn=${cdn}&skid=${cdn}`;
    expect(new Set(playlistKeys([copy('one'), copy('two')]))).toHaveLength(1);
  });

  it('knows a live playlist again each time that its player loads it', () => {
    const live = 'https://cdn.test/live/720p/index.m3u8';
    expect(playlistKey(`${live}?_HLS_msn=273&_HLS_part=2`)).toBe(playlistKey(live));
    expect(playlistKey(`${live}?quality=high&_HLS_skip=YES`)).toBe(
      playlistKey(`${live}?quality=high`),
    );
  });

  it('keeps whole addresses whose path has no identifier', () => {
    const plain = 'https://a.test/hls/720p.m3u8?route=north';
    expect(playlistNames(plain).path).toBeNull();
    expect(playlistKeys([plain])).toEqual([canonicalKey(plain)]);
  });
});

describe('identifiers in addresses', () => {
  const id = 'b7Kq02mZxW9sLessonOne';

  it('finds them in what a page writes next to a player', () => {
    expect(identifiersIn(`{"video":"${id}","poster":"lesson-1.jpg"}`)).toEqual([id]);
    expect(identifiersIn('lesson 12 of 40, uploaded 2026-12-01')).toEqual([]);
  });

  it('does not search every letter of a long text for a beginning', () => {
    const letters = 'a'.repeat(50_000);
    const started = performance.now();
    expect(identifiersIn(letters)).toEqual([]);
    expect(identifiersIn(`${letters}/${id}`)).toEqual([id]);
    expect(playlistKey(`https://a.test/${letters}/x.m3u8`)).toContain(letters);
    // About a millisecond for each. Trying them all takes over a second.
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('takes the last one of a path for the video', () => {
    const account = '4b1f0c9e-7a42-4c1d-9b1e-2f6a8d3c5e7f';
    const videoOf = (url: string) => playlistNames(url).identifier;
    expect(videoOf(`https://a.test/${account}/${id}.m3u8?token=x`)).toBe(id);
    expect(videoOf('https://a.test/hls/720p.m3u8')).toBeNull();
  });

  it('describes the kind of an address without what names the video', () => {
    const quality = (host: string, ticket: string) =>
      `https://${host}.video.test/v1/${ticket}/rendition.m3u8?signature=${ticket}`;
    const shapeOf = (url: string) => playlistNames(url).shape;
    expect(shapeOf(quality('east', id))).toBe('video.test/v1/*/rendition.m3u8');
    expect(shapeOf(quality('west', 'c3Rt81nYvU6pLessonTwo'))).toBe(shapeOf(quality('east', id)));
    expect(shapeOf(`https://stream.video.test/${id}.m3u8`)).toBe('video.test/*.m3u8');
    // Without an identifier the address may be that of any video.
    expect(shapeOf('https://a.test/hls/720p.m3u8')).toBeNull();
  });
});
