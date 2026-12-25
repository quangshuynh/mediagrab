/**
 * Human-readable descriptions of browser download interruption reasons
 * (`downloads.InterruptReason`) and whether retrying can help.
 */

const MESSAGES: Record<string, string> = {
  NETWORK_FAILED: 'The network connection failed.',
  NETWORK_TIMEOUT: 'The server took too long to respond.',
  NETWORK_DISCONNECTED: 'The internet connection was lost.',
  NETWORK_SERVER_DOWN: 'The server is unreachable.',
  NETWORK_INVALID_REQUEST: 'The request was rejected as invalid.',
  SERVER_FAILED: 'The server reported an error.',
  SERVER_NO_RANGE: 'The server does not support resuming this download.',
  SERVER_BAD_CONTENT: 'The server did not return the expected file.',
  SERVER_UNAUTHORIZED: 'The server requires you to be signed in to download this file.',
  SERVER_CERT_PROBLEM: "The server's certificate is not trusted.",
  SERVER_FORBIDDEN: 'The server refused access to this file (403 Forbidden).',
  SERVER_UNREACHABLE: 'The server could not be reached.',
  SERVER_CONTENT_LENGTH_MISMATCH: 'The server closed the connection before the whole file arrived.',
  SERVER_CROSS_ORIGIN_REDIRECT:
    'The server redirected the download to another site, which the browser blocks.',
  FILE_FAILED: 'The file could not be written.',
  FILE_ACCESS_DENIED: 'The browser could not write to the download folder (access denied).',
  FILE_NO_SPACE: 'There is not enough free disk space.',
  FILE_NAME_TOO_LONG: 'The file name is too long for the file system.',
  FILE_TOO_LARGE: 'The file is too large for the file system.',
  FILE_VIRUS_INFECTED: 'The file was blocked by virus scanning.',
  FILE_TRANSIENT_ERROR: 'A temporary file system error occurred.',
  FILE_BLOCKED: 'The browser or system policy blocked this file.',
  FILE_SECURITY_CHECK_FAILED: "The browser's security check failed.",
  FILE_TOO_SHORT: 'The file is shorter than expected.',
  FILE_HASH_MISMATCH: 'The downloaded file does not match the expected data.',
  FILE_SAME_AS_SOURCE: 'The download would overwrite its own source.',
  USER_CANCELED: 'The download was cancelled.',
  USER_SHUTDOWN: 'The browser was closed during the download.',
  CRASH: 'The browser crashed during the download.',
};

const RETRYABLE = new Set([
  'NETWORK_FAILED',
  'NETWORK_TIMEOUT',
  'NETWORK_DISCONNECTED',
  'NETWORK_SERVER_DOWN',
  'SERVER_FAILED',
  'SERVER_UNREACHABLE',
  'SERVER_NO_RANGE',
  'SERVER_CONTENT_LENGTH_MISMATCH',
  'FILE_TRANSIENT_ERROR',
  'USER_SHUTDOWN',
  'CRASH',
]);

/** How servers answer when an address is not, or no longer, valid. */
const REFUSALS = new Set(['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT']);

export interface InterruptDescription {
  message: string;
  retryable: boolean;
  cancelled: boolean;
}

/** `expired`: the file's address has said itself that it works no longer. */
export function describeInterruptReason(reason: string, expired = false): InterruptDescription {
  const refused = REFUSALS.has(reason);
  return {
    message:
      refused && expired
        ? 'The address of this file has expired. Reload the page, then retry the download.'
        : (MESSAGES[reason] ?? `The download failed (${reason}).`),
    retryable: RETRYABLE.has(reason),
    cancelled: reason === 'USER_CANCELED',
  };
}
