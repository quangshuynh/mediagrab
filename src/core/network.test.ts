import { describe, expect, it } from 'vitest';
import { candidateFromResponse, totalFromContentRange } from './network';

const response = (overrides: Partial<Parameters<typeof candidateFromResponse>[0]> = {}) => ({
  url: 'https://cdn.test/movie.mp4',
  type: 'media',
  statusCode: 200,
  responseHeaders: [
    { name: 'Content-Type', value: 'video/mp4' },
    { name: 'Content-Length', value: '5242880' },
  ],
  ...overrides,
});

describe('totalFromContentRange', () => {
  it.each([
    ['bytes 0-1023/5242880', 5242880],
    ['bytes 100-200/*', null],
    ['garbage', null],
    [null, null],
  ])('%s -> %s', (header, expected) => {
    expect(totalFromContentRange(header)).toBe(expected);
  });
});

describe('candidateFromResponse', () => {
  it('builds a candidate from media response headers', () => {
    expect(candidateFromResponse(response())).toMatchObject({
      url: 'https://cdn.test/movie.mp4',
      method: 'network',
      mimeHint: 'video/mp4',
      mimeFromHeader: true,
      size: 5242880,
      requestType: 'media',
      partialResponse: false,
    });
  });

  it('says when the response came, if the browser does', () => {
    expect(candidateFromResponse(response({ timeStamp: 1234.5 }))?.requestedAt).toBe(1234.5);
    expect(candidateFromResponse(response())?.requestedAt).toBeNull();
  });

  it('takes the total size from Content-Range for partial responses', () => {
    const candidate = candidateFromResponse(
      response({
        statusCode: 206,
        responseHeaders: [
          { name: 'content-type', value: 'video/mp4' },
          { name: 'content-length', value: '1024' },
          { name: 'content-range', value: 'bytes 0-1023/9000000' },
        ],
      }),
    );
    expect(candidate).toMatchObject({ size: 9000000, partialResponse: true });
  });

  it('keeps the Content-Disposition header for the filename', () => {
    const candidate = candidateFromResponse(
      response({
        responseHeaders: [
          { name: 'Content-Type', value: 'audio/mpeg' },
          { name: 'Content-Disposition', value: 'attachment; filename="song.mp3"' },
        ],
      }),
    );
    expect(candidate?.contentDisposition).toBe('attachment; filename="song.mp3"');
  });

  it('accepts manifests identified only by their extension', () => {
    expect(
      candidateFromResponse(
        response({
          url: 'https://cdn.test/hls/master.m3u8',
          type: 'xmlhttprequest',
          responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
        }),
      ),
    ).not.toBeNull();
  });

  it('accepts a generic MIME type when Content-Disposition names a media file', () => {
    const candidate = candidateFromResponse(
      response({
        url: 'https://files.test/download?id=42',
        type: 'xmlhttprequest',
        responseHeaders: [
          { name: 'Content-Type', value: 'application/octet-stream' },
          { name: 'Content-Disposition', value: "attachment; filename*=UTF-8''Lesson%2042.mp4" },
        ],
      }),
    );
    expect(candidate).toMatchObject({
      mimeHint: 'application/octet-stream',
      contentDisposition: "attachment; filename*=UTF-8''Lesson%2042.mp4",
    });
  });

  it('accepts media served from extensionless URLs by its Content-Type', () => {
    expect(
      candidateFromResponse(
        response({
          url: 'https://media.test/v/8f3a1c',
          responseHeaders: [{ name: 'Content-Type', value: 'video/webm' }],
        }),
      ),
    ).toMatchObject({ mimeHint: 'video/webm' });
  });

  it('ignores generic downloads whose attachment name is not media', () => {
    expect(
      candidateFromResponse(
        response({
          url: 'https://files.test/download?id=7',
          type: 'xmlhttprequest',
          responseHeaders: [
            { name: 'Content-Type', value: 'application/octet-stream' },
            { name: 'Content-Disposition', value: 'attachment; filename="report.pdf"' },
          ],
        }),
      ),
    ).toBeNull();
  });

  it('ignores responses that are neither media by type nor by extension', () => {
    expect(
      candidateFromResponse(
        response({
          url: 'https://api.test/feed',
          type: 'xmlhttprequest',
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        }),
      ),
    ).toBeNull();
  });

  it('ignores failed and redirected responses', () => {
    expect(candidateFromResponse(response({ statusCode: 404 }))).toBeNull();
    expect(candidateFromResponse(response({ statusCode: 302 }))).toBeNull();
  });

  it('never copies cookies or authorization headers into the candidate', () => {
    const candidate = candidateFromResponse(
      response({
        responseHeaders: [
          { name: 'Content-Type', value: 'video/mp4' },
          { name: 'Set-Cookie', value: 'session=secret' },
          { name: 'Authorization', value: 'Bearer secret' },
        ],
      }),
    );
    expect(JSON.stringify(candidate)).not.toContain('secret');
  });
});
