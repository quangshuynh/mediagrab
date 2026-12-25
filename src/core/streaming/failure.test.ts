import { describe, expect, it } from 'vitest';
import type { StreamInfo } from '../media/types';
import {
  describeFailure,
  failureOf,
  isUnavailable,
  needsAccess,
  type FailedRequest,
} from './failure';

const now = 1_750_000_000_000;
const address = 'https://stream.video.test/a1.m3u8?token=x';
const answered = (status: number, url = address): FailedRequest => ({ url, status });
const reason = (
  request: FailedRequest | null,
  context: Partial<{ access: boolean; online: boolean }> = {},
) =>
  failureOf(
    { error: 'Broken.', code: 'network', request },
    { access: true, online: true, now, ...context },
  ).reason;

describe('failureOf', () => {
  it('tells a missing permission from a refusal by the server', () => {
    // The browser hides the answer of a server it may not let the extension read.
    expect(reason({ url: address, status: null }, { access: false })).toBe('permission');
    expect(reason({ url: address, status: null })).toBe('network');
    expect(reason({ url: address, status: null }, { access: false, online: false })).toBe(
      'network',
    );
    expect(reason(answered(403), { access: false })).toBe('refused');
    expect(reason(answered(401))).toBe('refused');
  });

  it('does not ask for access to a server that MediaGrab has just been reading', () => {
    const broken = { url: address, status: null, readable: true };
    expect(reason(broken, { access: false })).toBe('network');
  });

  it('tells an address that has ended from one that never worked', () => {
    const until = (seconds: number) => `https://cdn.test/a.m3u8?expires=${seconds}&signature=x`;
    expect(reason(answered(403, until(now / 1000 - 60)))).toBe('expired');
    expect(reason(answered(403, until(now / 1000 + 60)))).toBe('refused');
    expect(reason(answered(404, until(now / 1000 - 60)))).toBe('expired');
    expect(reason(answered(404))).toBe('not-found');
  });

  it('names what passes by itself', () => {
    expect(reason(answered(429))).toBe('rate-limited');
    expect(reason(answered(503))).toBe('server-error');
    expect(reason({ url: address, status: null, timedOut: true }, { access: false })).toBe(
      'timeout',
    );
  });

  it('keeps the facts, but no address', () => {
    const failure = failureOf(
      { error: 'Broken.', code: 'invalid', request: answered(403) },
      { access: false, online: true, now },
    );
    expect(failure).toEqual({
      reason: 'refused',
      status: 403,
      origin: 'https://stream.video.test',
      access: false,
      at: now,
    });
  });

  it('takes an answer that is no manifest for what it is', () => {
    const failure = failureOf(
      { error: 'This is not an HLS playlist.', code: 'invalid', request: null },
      { access: true, online: true, now },
    );
    expect(failure.reason).toBe('invalid');
    expect(describeFailure(failure, 'This is not an HLS playlist.')).toContain(
      'This is not an HLS playlist.',
    );
  });
});

describe('describeFailure', () => {
  const describeAs = (request: FailedRequest, access = true) =>
    describeFailure(
      failureOf({ error: 'Broken.', code: 'network', request }, { access, online: true, now }),
      'Broken.',
    );

  it('says who refused, with which status, and never the address', () => {
    const text = describeAs(answered(403));
    expect(text).toContain('stream.video.test');
    expect(text).toContain('HTTP 403');
    expect(text).not.toContain('token');
  });

  it('asks for access only when access is missing', () => {
    expect(describeAs({ url: address, status: null }, false)).toMatch(/access/i);
    expect(describeAs(answered(403))).not.toMatch(/allow access/i);
  });

  it('tells a server that wants a sign-in from one that refuses', () => {
    expect(describeAs(answered(401))).toMatch(/asks for a sign-in \(HTTP 401\)/);
    expect(describeAs(answered(403))).not.toMatch(/sign-in/);
  });

  it('says that a refusal may be about the sign-in it could not send', () => {
    expect(describeAs(answered(403), false)).toMatch(/could not ask with your sign-in/);
  });

  it('asks for a new address when the old one has ended', () => {
    const ended = `https://cdn.test/a.m3u8?expires=${now / 1000 - 5}`;
    expect(describeAs(answered(403, ended))).toMatch(/expired.*reload/is);
  });

  it('does not send the user to reload another page than the one it was found on', () => {
    for (const request of [
      answered(403),
      answered(404),
      answered(403, `https://cdn.test/a.m3u8?expires=${now / 1000 - 5}`),
    ]) {
      const failure = failureOf(
        { error: 'x', code: 'network', request },
        { access: true, online: true, now },
      );
      expect(describeFailure(failure, 'x')).toMatch(/reload/i);
      expect(describeFailure(failure, 'x', true)).not.toMatch(/reload/i);
      expect(describeFailure(failure, 'x', true)).toMatch(/open its page again/i);
    }
  });
});

describe('what a failure means for the list', () => {
  const failed = (request: FailedRequest, access: boolean): StreamInfo => ({
    protocol: 'hls',
    state: 'failed',
    error: 'Broken.',
    failure: failureOf({ error: 'x', code: 'network', request }, { access, online: true, now }),
    analysis: null,
    observedSegments: 0,
  });

  it('offers access only where it could change the answer', () => {
    expect(needsAccess(failed({ url: address, status: null }, false))).toBe(true);
    expect(needsAccess(failed(answered(403), false))).toBe(true);
    expect(needsAccess(failed(answered(403), true))).toBe(false);
    expect(needsAccess(failed(answered(404), false))).toBe(false);
    expect(needsAccess(failed(answered(503), false))).toBe(false);
    expect(needsAccess(null)).toBe(false);
  });

  it('counts a stream as unavailable only when waiting does not help', () => {
    expect(isUnavailable(failed(answered(403), true))).toBe(true);
    expect(isUnavailable(failed(answered(404), true))).toBe(true);
    expect(isUnavailable(failed(answered(503), true))).toBe(false);
    expect(isUnavailable(failed({ url: address, status: null }, true))).toBe(false);
    const pending: StreamInfo = { ...failed(answered(403), true), state: 'pending', failure: null };
    expect(isUnavailable(pending)).toBe(false);
    expect(isUnavailable({ ...pending, deferred: true })).toBe(true);
  });
});
