import { isExpired } from '../media/expiry';
import type { StreamFailure, StreamFailureReason, StreamInfo } from '../media/types';

/** A request for a part of a stream that did not bring it. */
export interface FailedRequest {
  url: string;
  /** The status the server answered with; null when there was no answer to read. */
  status: number | null;
  timedOut?: boolean;
  /** MediaGrab has just been reading from this server, so it may do so. */
  readable?: boolean;
}

/** What went wrong, as the code that reads streams reports it. */
export interface FailedAnalysis {
  error: string;
  code: string;
  request?: FailedRequest | null;
}

export interface FailureContext {
  /** Whether MediaGrab may read the origin of the request. */
  access: boolean;
  online: boolean;
  now: number;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function reasonOfAnswer(status: number, url: string, now: number): StreamFailureReason {
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server-error';
  if (isExpired(url, now)) return 'expired';
  return status === 404 || status === 410 ? 'not-found' : 'refused';
}

/**
 * Why a stream could not be read. A browser hides the answers of servers that
 * an extension may not read: without access to the server, a request without
 * an answer means that access is what is missing. Any status is an answer of
 * the server itself, which no permission changes.
 */
export function failureOf(failed: FailedAnalysis, context: FailureContext): StreamFailure {
  const { request } = failed;
  let reason: StreamFailureReason;
  if (failed.code === 'internal') reason = 'internal';
  else if (!request) reason = failed.code === 'network' ? 'network' : 'invalid';
  else if (request.status != null) {
    reason = reasonOfAnswer(request.status, request.url, context.now);
  } else if (request.timedOut) reason = 'timeout';
  else {
    const isAllowed = context.access || request.readable === true;
    reason = context.online && !isAllowed ? 'permission' : 'network';
  }
  return {
    reason,
    status: request?.status ?? null,
    origin: request ? originOf(request.url) : null,
    access: context.access,
    at: context.now,
  };
}

/**
 * MediaGrab has no access to the server that a request failed at: with access
 * the answer may be another. A server that refuses may want the user's sign-in,
 * which the browser sends only to sites that an extension may read.
 */
export function lacksAccess({ access, reason }: StreamFailure): boolean {
  return !access && (reason === 'permission' || reason === 'refused');
}

/** The stream could not be read for want of access to its server. */
export function needsAccess(stream: StreamInfo | null | undefined): boolean {
  return stream?.state === 'failed' && stream.failure != null && lacksAccess(stream.failure);
}

/** Nobody has read this stream, though it was tried, or tried with others of its server. */
export function couldNotRead(stream: StreamInfo | null | undefined): boolean {
  return stream?.state === 'failed' || (stream?.state === 'pending' && stream.deferred === true);
}

const FINAL_REASONS = new Set<StreamFailureReason>(['refused', 'expired', 'not-found', 'invalid']);

/** The server does not give this stream out, or is not expected to. Waiting does not change that. */
export function isUnavailable(stream: StreamInfo | null | undefined): boolean {
  if (!stream) return false;
  if (stream.state === 'pending') return stream.deferred === true;
  return stream.state === 'failed' && stream.failure != null
    ? FINAL_REASONS.has(stream.failure.reason)
    : false;
}

/**
 * What happened and what helps, for the user. `error` says what is wrong with
 * an invalid answer; `earlier` that the tab no longer shows the stream's page.
 */
export function describeFailure(failure: StreamFailure, error: string, earlier = false): string {
  const host = failure.origin ? new URL(failure.origin).hostname : 'The server';
  const status = failure.status == null ? '' : ` (HTTP ${failure.status})`;
  switch (failure.reason) {
    case 'permission':
      return `MediaGrab needs access to ${host} to read this stream.`;
    case 'refused':
      if (!failure.access) {
        return (
          `${host} refused the request${status}. MediaGrab has no access to this site, so it ` +
          'could not ask with your sign-in for it.'
        );
      }
      if (failure.status === 401) {
        return (
          `${host} asks for a sign-in${status}. Sign in on ` +
          (earlier ? 'its page, start the video and check there.' : 'the page, then check again.')
        );
      }
      return (
        `${host} refused the request${status}. Some services answer only their own player, and ` +
        'MediaGrab does not get around that. ' +
        (earlier
          ? 'Its address may also be too old: open its page again, start the video and check there.'
          : 'If the page has been open for a while, reload it, start the video and check again.')
      );
    case 'expired':
      return (
        `The address of this stream has expired${status}. ` +
        (earlier ? 'Open its page again' : 'Reload the page or start the video again') +
        ': MediaGrab then finds the new address.'
      );
    case 'not-found':
      return (
        `${host} has nothing at this address any more${status}. ` +
        `${earlier ? 'Open its page again' : 'Reload the page'} to find the current one.`
      );
    case 'rate-limited':
      return `${host} asks for a break after too many requests${status}. Check again in a few minutes.`;
    case 'server-error':
      return `${host} could not answer${status}. The problem is on its side: check again later.`;
    case 'timeout':
      return `${host} did not answer in time${status}. Check again later.`;
    case 'network':
      return `MediaGrab could not reach ${host}. Check your connection, then try again.`;
    case 'invalid':
      return `The server's answer is not a stream that MediaGrab can read. ${error}`;
    case 'internal':
      return 'Something went wrong inside MediaGrab, so this stream has not been read. Check again.';
  }
}
