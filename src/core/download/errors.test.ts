import { describe, expect, it } from 'vitest';
import { describeInterruptReason } from './errors';

describe('describeInterruptReason', () => {
  it('treats network interruptions as retryable', () => {
    expect(describeInterruptReason('NETWORK_FAILED')).toMatchObject({ retryable: true });
    expect(describeInterruptReason('NETWORK_TIMEOUT').retryable).toBe(true);
    expect(describeInterruptReason('SERVER_FAILED').retryable).toBe(true);
  });

  it('does not retry authorization failures', () => {
    const forbidden = describeInterruptReason('SERVER_FORBIDDEN');
    expect(forbidden.retryable).toBe(false);
    expect(forbidden.message).toContain('refused');
    expect(describeInterruptReason('SERVER_UNAUTHORIZED').retryable).toBe(false);
  });

  it('reports a full disk clearly and does not retry it', () => {
    const noSpace = describeInterruptReason('FILE_NO_SPACE');
    expect(noSpace.retryable).toBe(false);
    expect(noSpace.message).toContain('disk');
  });

  it('recognises user cancellation', () => {
    expect(describeInterruptReason('USER_CANCELED').cancelled).toBe(true);
  });

  it('falls back to a generic message for unknown reasons', () => {
    expect(describeInterruptReason('SOMETHING_NEW')).toMatchObject({
      retryable: false,
      cancelled: false,
      message: 'The download failed (SOMETHING_NEW).',
    });
  });
});
