import { FolderOpen, ListChecks, Pause, Play, RotateCcw, Trash2, X } from 'lucide-react';
import { savedPath } from '../core/download/history';
import { isTerminal } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import type { DownloadAction } from '../core/messages';
import type { Settings } from '../core/settings/settings';
import { formatBytes } from '../core/util/format';
import { ext } from '../platform/browser';
import { CATEGORY_META } from '../ui/categories';
import { Button, buttonClass, cx, EmptyState, IconButton } from '../ui/components';
import { request } from '../ui/hooks';
import { JobStatus } from '../ui/media';
import { PageHeader } from './App';

function act(jobId: string, action: DownloadAction) {
  void request({ type: 'download/action', jobId, action });
}

export function DownloadsView({ jobs, settings }: { jobs: DownloadJob[]; settings: Settings }) {
  const active = jobs.filter((job) => !isTerminal(job.state));
  const finished = jobs.filter((job) => isTerminal(job.state));
  return (
    <div>
      <PageHeader
        title="Downloads"
        description={`Up to ${settings.downloads.maxConcurrent} at a time. Files are saved by your browser into its download folder${settings.downloads.subdirectory ? `, under "${settings.downloads.subdirectory}"` : ''}.`}
        actions={
          <>
            <a href="#settings" className={buttonClass()}>
              Download settings
            </a>
            <Button
              icon={Trash2}
              disabled={finished.length === 0}
              onClick={() => void request({ type: 'download/clear-finished' })}
            >
              Clear finished
            </Button>
          </>
        }
      />
      {jobs.length === 0 ? (
        <EmptyState icon={ListChecks} title="No downloads in this session">
          Downloads you start appear here with their progress. Past downloads are listed under
          History.
        </EmptyState>
      ) : (
        <div className="space-y-6 px-6 py-5">
          {active.length > 0 ? <JobTable title="In progress and queued" jobs={active} /> : null}
          {finished.length > 0 ? (
            <JobTable title="Finished in this session" jobs={finished} />
          ) : null}
        </div>
      )}
    </div>
  );
}

function JobTable({ title, jobs }: { title: string; jobs: DownloadJob[] }) {
  return (
    <section
      aria-label={title}
      className="overflow-hidden rounded-lg border border-line bg-surface"
    >
      <header className="flex items-center justify-between border-b border-line bg-raised px-4 py-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-[12px] text-muted tabular">{jobs.length}</span>
      </header>
      <ul className="divide-y divide-line">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </ul>
    </section>
  );
}

function JobRow({ job }: { job: DownloadJob }) {
  const category = job.media?.category ?? 'video';
  const meta = CATEGORY_META[category];
  const name = job.media?.title ?? job.filename.split('/').pop() ?? job.filename;
  const browserId = job.browserDownloadIds.at(-1);
  const canPause = job.kind === 'direct' && job.state === 'downloading';
  const canResume = job.kind === 'direct' && job.state === 'paused';
  // A failed or cancelled download saved nothing, so show the name it was asked to have.
  const path = job.state === 'failed' || job.state === 'cancelled' ? job.filename : savedPath(job);
  return (
    <li className="relative flex items-start gap-3 py-3 pr-3 pl-4">
      <span
        className={cx('absolute top-3 bottom-3 left-0 w-[3px] rounded-r', meta.lane)}
        aria-hidden
      />
      <meta.icon className={cx('mt-0.5 size-4 shrink-0', meta.text)} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="truncate font-medium" title={name}>
            {name}
          </span>
          <span className="text-[12px] text-muted">
            {job.kind === 'stream' ? `${job.stream?.protocol.toUpperCase() ?? ''} stream` : 'File'}
            {job.media?.quality ? `, ${job.media.quality}` : ''}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[12px] text-faint" title={path}>
          {path}
        </p>
        <JobStatus job={job} />
        {job.state === 'completed' && job.totalBytes ? (
          <p className="text-[12px] text-muted tabular">{formatBytes(job.totalBytes)}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {canPause ? (
          <IconButton label="Pause" icon={Pause} onClick={() => act(job.id, 'pause')} />
        ) : null}
        {canResume ? (
          <IconButton label="Resume" icon={Play} onClick={() => act(job.id, 'resume')} />
        ) : null}
        {!isTerminal(job.state) ? (
          <IconButton label="Cancel" icon={X} onClick={() => act(job.id, 'cancel')} />
        ) : null}
        {job.state === 'failed' || job.state === 'cancelled' ? (
          <IconButton label="Retry" icon={RotateCcw} onClick={() => act(job.id, 'retry')} />
        ) : null}
        {job.state === 'completed' && browserId != null ? (
          <IconButton
            label="Show in folder"
            icon={FolderOpen}
            onClick={() => ext.downloads.show(browserId)}
          />
        ) : null}
        {isTerminal(job.state) ? (
          <IconButton
            label="Remove from list"
            icon={Trash2}
            onClick={() => act(job.id, 'remove')}
          />
        ) : null}
      </div>
    </li>
  );
}
