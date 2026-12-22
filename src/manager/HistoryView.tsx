import { ExternalLink, FolderOpen, History as HistoryIcon, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HistoryEntry } from '../core/download/history';
import type { DownloadJob } from '../core/download/types';
import { safeExternalUrl } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import { formatBytes } from '../core/util/format';
import { ext } from '../platform/browser';
import { clearHistory, deleteHistoryEntries, listHistory } from '../platform/db';
import { CATEGORY_META } from '../ui/categories';
import { Button, buttonClass, cx, EmptyState, IconButton, Select } from '../ui/components';
import { PageHeader } from './App';

type StatusFilter = 'all' | HistoryEntry['state'];

export function HistoryView({ jobs, settings }: { jobs: DownloadJob[]; settings: Settings }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const finishedCount = jobs.filter((job) => job.finishedAt != null).length;

  const load = useCallback(() => {
    void listHistory().then(setEntries);
  }, []);

  useEffect(() => {
    load();
  }, [load, finishedCount]);

  const visible = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (entries ?? []).filter((entry) => {
      if (status !== 'all' && entry.state !== status) return false;
      const haystack =
        `${entry.title} ${entry.filename} ${entry.siteDomain ?? ''} ${entry.url}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [entries, query, status]);

  const retention =
    settings.privacy.historyRetentionDays === 0
      ? 'History is turned off, so new downloads are not recorded.'
      : `Entries are kept for ${settings.privacy.historyRetentionDays} days. Links are stored without credentials or signatures.`;

  return (
    <div>
      <PageHeader
        title="History"
        description={retention}
        actions={
          <>
            <a href="#settings" className={buttonClass()}>
              Change retention
            </a>
            {confirmClear ? (
              <>
                <Button
                  variant="danger"
                  icon={Trash2}
                  onClick={() =>
                    void clearHistory().then(() => {
                      setConfirmClear(false);
                      load();
                    })
                  }
                >
                  Delete all history
                </Button>
                <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                  Keep it
                </Button>
              </>
            ) : (
              <Button
                icon={Trash2}
                disabled={!entries?.length}
                onClick={() => setConfirmClear(true)}
              >
                Clear history
              </Button>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-6 py-3">
        <label className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-2 left-2.5 size-4 text-faint"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search history"
            aria-label="Search history"
            className="h-8 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-[13px] placeholder:text-faint"
          />
        </label>
        <Select
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All results' },
            { value: 'completed', label: 'Saved' },
            { value: 'failed', label: 'Failed' },
            { value: 'cancelled', label: 'Cancelled' },
          ]}
        />
      </div>
      {entries === null ? null : visible.length === 0 ? (
        <EmptyState
          icon={HistoryIcon}
          title={entries.length === 0 ? 'No download history yet' : 'Nothing matches'}
        >
          {entries.length === 0
            ? 'Finished downloads are listed here.'
            : 'Try another search or status.'}
        </EmptyState>
      ) : (
        <div className="px-6 py-5">
          <div className="relative overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[720px] text-left text-[13px]">
              <thead className="border-b border-line bg-raised text-[12px] text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Media</th>
                  <th className="px-3 py-2 font-medium">Website</th>
                  <th className="px-3 py-2 font-medium">Result</th>
                  <th className="px-3 py-2 text-right font-medium">Size</th>
                  <th className="px-3 py-2 font-medium">Finished</th>
                  <th className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((entry) => (
                  <HistoryRow
                    key={entry.id}
                    entry={entry}
                    onDelete={() => void deleteHistoryEntries([entry.id]).then(load)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function HistoryRow({ entry, onDelete }: { entry: HistoryEntry; onDelete: () => void }) {
  const meta = CATEGORY_META[entry.category];
  const page = entry.pageUrl ? safeExternalUrl(entry.pageUrl) : null;
  return (
    <tr>
      <td className="max-w-[340px] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className={cx('h-7 w-[3px] shrink-0 rounded-full', meta.lane)} aria-hidden />
          <div className="min-w-0">
            <div className="truncate font-medium" title={entry.title}>
              {entry.title}
            </div>
            <div
              className="truncate text-[12px] text-faint"
              title={entry.savedPath ?? entry.filename}
            >
              {entry.savedPath ?? entry.filename}
            </div>
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5 text-muted">{entry.siteDomain ?? 'Unknown'}</td>
      <td className="px-3 py-2.5">
        <span
          className={
            entry.state === 'completed'
              ? 'text-success'
              : entry.state === 'failed'
                ? 'text-danger'
                : 'text-muted'
          }
          title={entry.error ?? undefined}
        >
          {entry.state === 'completed'
            ? 'Saved'
            : entry.state === 'failed'
              ? 'Failed'
              : 'Cancelled'}
        </span>
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap text-muted tabular">
        {formatBytes(entry.size)}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-muted tabular">
        {new Date(entry.finishedAt).toLocaleString()}
      </td>
      <td className="px-3 py-2.5">
        <div className="flex justify-end gap-0.5">
          {entry.state === 'completed' && entry.browserDownloadId != null ? (
            <IconButton
              label="Show in folder"
              icon={FolderOpen}
              onClick={() => ext.downloads.show(entry.browserDownloadId ?? 0)}
            />
          ) : null}
          {page ? (
            <IconButton
              label="Open source page"
              icon={ExternalLink}
              onClick={() => void ext.tabs.create({ url: page })}
            />
          ) : null}
          <IconButton label="Delete entry" icon={Trash2} onClick={onDelete} />
        </div>
      </td>
    </tr>
  );
}
