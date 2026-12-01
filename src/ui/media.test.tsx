import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createJob, transition } from '../core/download/state';
import { JobStatus } from './media';

const queued = createJob({
  id: 'job-1',
  kind: 'direct',
  url: 'https://cdn.example.com/clip.mp4',
  filename: 'MediaGrab/example.com/clip.mp4',
  saveAs: false,
  maxAttempts: 3,
  media: null,
  incognito: false,
  now: 0,
});

describe('JobStatus', () => {
  it('shows a download waiting in the queue as an empty, still bar', () => {
    const html = renderToStaticMarkup(<JobStatus job={queued} />);
    expect(html).toContain('Waiting in queue');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).not.toContain('animate-pulse');
  });

  it('animates the bar while the browser is starting the download', () => {
    const starting = transition(queued, { type: 'start' }, 10);
    const html = renderToStaticMarkup(<JobStatus job={starting} />);
    expect(html).toContain('Starting');
    expect(html).not.toContain('aria-valuenow');
    expect(html).toContain('animate-pulse');
  });
});
