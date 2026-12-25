import {
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Link,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { LibraryEntry } from '../core/api';
import type { DownloadJob } from '../core/download/types';
import {
  filterOptionsFromSettings,
  filterRecords,
  sortRecords,
  type CategoryFilter,
  type SortKey,
} from '../core/media/filter';
import { MEDIA_CATEGORIES, type MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import { siteDomain } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import { CATEGORY_META } from '../ui/categories';
import { Button, cx, EmptyState, IconButton, Menu, Notice, Select, Sheet } from '../ui/components';
import { request, useCopy } from '../ui/hooks';
import {
  canPreview,
  copyableUrl,
  DetailsView,
  JobStatus,
  latestJobsByMedia,
  MediaFacts,
  MediaThumb,
  mediaName,
  openSourcePage,
  PreviewView,
  startDownloads,
  UnsupportedReason,
} from '../ui/media';
import { StreamAccessNotice, StreamControls, useStreamChecks } from '../ui/streams';
import { PageHeader } from './App';

type GroupBy = 'site' | 'type' | 'none';

/** From this width on, details stand beside the list (Tailwind's "xl"); below, in a dialog. */
const WIDE_WINDOW = '(min-width: 80rem)';

const SORTS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'relevance', label: 'Best first' },
  { value: 'detected', label: 'Newest' },
  { value: 'size', label: 'Largest' },
  { value: 'resolution', label: 'Highest resolution' },
  { value: 'duration', label: 'Longest' },
  { value: 'name', label: 'Name' },
  { value: 'type', label: 'Type' },
];

export function LibraryView({
  records,
  jobs,
  settings,
}: {
  records: LibraryEntry[];
  jobs: DownloadJob[];
  settings: Settings;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [groupBy, setGroupBy] = useState<GroupBy>('site');
  const [sort, setSort] = useState<SortKey>('relevance');
  const [showHidden, setShowHidden] = useState(false);
  const [showAds, setShowAds] = useState(settings.detection.showLikelyAds);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const [opened, setOpened] = useState<MediaRecord | null>(null);
  const jobsByMedia = useMemo(() => latestJobsByMedia(jobs), [jobs]);

  const visible = useMemo(() => {
    const options = filterOptionsFromSettings(settings, { query, category, showHidden, showAds });
    return sortRecords(
      filterRecords(records, options),
      sort,
      sort === 'name' || sort === 'type' ? 'asc' : 'desc',
    );
  }, [records, settings, query, category, showHidden, showAds, sort]);

  const groups = useMemo(() => {
    const map = new Map<string, LibraryEntry[]>();
    for (const record of visible) {
      const key =
        groupBy === 'site'
          ? (siteDomain(record.pageUrl) ?? 'Other')
          : groupBy === 'type'
            ? CATEGORY_META[record.category].plural
            : 'All detected media';
      const group = map.get(key) ?? [];
      group.push(record as LibraryEntry);
      map.set(key, group);
    }
    return [...map.entries()];
  }, [visible, groupBy]);

  const checking = useStreamChecks(visible);
  const selectedRecords = visible.filter((record) => selected.has(record.id));
  const focusedRecord = visible.find((record) => record.id === focused) ?? null;
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const showDetails = (record: MediaRecord) => {
    setFocused(record.id);
    if (!window.matchMedia(WIDE_WINDOW).matches) setOpened(record);
  };

  const downloadRecords = async (
    items: MediaRecord[],
    options: { saveAs?: boolean; stream?: StreamSelection } = {},
  ) => {
    const downloadable = items.filter((record) => record.capability !== 'none');
    if (downloadable.length === 0) {
      setMessage({ tone: 'danger', text: 'None of the selected items can be downloaded.' });
      return;
    }
    try {
      const response = await startDownloads(
        downloadable.map((record) => ({ record, stream: options.stream })),
        options.saveAs ?? settings.downloads.saveAs,
      );
      const skipped = items.length - downloadable.length + response.errors.length;
      setMessage({
        tone: response.errors.length > 0 ? 'danger' : 'info',
        text: `Added ${response.jobs.length} ${response.jobs.length === 1 ? 'download' : 'downloads'} to the queue${skipped > 0 ? `; ${skipped} could not be downloaded` : ''}.`,
      });
      setSelected(new Set());
    } catch (error) {
      setMessage({
        tone: 'danger',
        text: error instanceof Error ? error.message : 'Download failed.',
      });
    }
  };

  const hide = (items: MediaRecord[], hidden: boolean) => {
    const byTab = new Map<number, string[]>();
    for (const record of items)
      byTab.set(record.tabId, [...(byTab.get(record.tabId) ?? []), record.id]);
    for (const [tabId, mediaIds] of byTab)
      void request({ type: 'media/set-hidden', tabId, mediaIds, hidden });
    setSelected(new Set());
  };

  return (
    <div>
      <PageHeader
        title="Detected media"
        description="Media found in your open tabs. Items disappear when their tab closes or navigates away."
        actions={
          <Button icon={Trash2} onClick={() => void request({ type: 'records/clear-all' })}>
            Clear detected media
          </Button>
        }
      />
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-line bg-surface/95 px-6 py-3 backdrop-blur">
        <label className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-2 left-2.5 size-4 text-faint"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search names, links and pages"
            aria-label="Search detected media"
            className="h-8 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-[13px] placeholder:text-faint"
          />
        </label>
        <Select
          label="Category"
          value={category}
          onChange={setCategory}
          options={[
            { value: 'all', label: 'All types' },
            ...MEDIA_CATEGORIES.map((value) => ({ value, label: CATEGORY_META[value].plural })),
          ]}
        />
        <Select
          label="Group by"
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: 'site', label: 'Group by website' },
            { value: 'type', label: 'Group by type' },
            { value: 'none', label: 'No grouping' },
          ]}
        />
        <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
        <label className="flex items-center gap-1.5 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={showAds}
            onChange={(event) => setShowAds(event.target.checked)}
          />
          Likely ads
        </label>
        <label className="flex items-center gap-1.5 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) => setShowHidden(event.target.checked)}
          />
          Hidden items
        </label>
      </div>

      {selectedRecords.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-raised px-6 py-2">
          <span className="text-[13px] font-medium">{selectedRecords.length} selected</span>
          <Button
            variant="primary"
            icon={Download}
            onClick={() => void downloadRecords(selectedRecords)}
          >
            Download selected
          </Button>
          <Button icon={EyeOff} onClick={() => hide(selectedRecords, true)}>
            Hide
          </Button>
          <Button variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : null}

      <StreamAccessNotice records={visible} />

      {message ? (
        <div className="px-6 pt-4">
          <Notice
            tone={message.tone}
            live
            action={
              <button
                type="button"
                className="text-muted hover:text-ink"
                onClick={() => setMessage(null)}
              >
                Dismiss
              </button>
            }
          >
            {message.text}
          </Notice>
        </div>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState
          icon={Search}
          title={records.length === 0 ? 'Nothing detected yet' : 'Nothing matches these filters'}
        >
          {records.length === 0
            ? 'Open a page with media and click the MediaGrab button, or allow automatic detection on a site.'
            : 'Change the search, category or filters to see more.'}
        </EmptyState>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 px-6 py-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-5">
            {groups.map(([group, items]) => {
              const allSelected = items.every((record) => selected.has(record.id));
              return (
                <section
                  key={group}
                  aria-label={group}
                  className="overflow-hidden rounded-lg border border-line bg-surface"
                >
                  <header className="flex items-center gap-3 border-b border-line bg-raised px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select all in ${group}`}
                      checked={allSelected}
                      onChange={() =>
                        setSelected((current) => {
                          const next = new Set(current);
                          for (const record of items) {
                            if (allSelected) next.delete(record.id);
                            else next.add(record.id);
                          }
                          return next;
                        })
                      }
                    />
                    <h2 className="flex-1 font-semibold">{group}</h2>
                    <span className="text-[12px] text-muted tabular">{items.length}</span>
                  </header>
                  <ul className="divide-y divide-line">
                    {items.map((record) => (
                      <LibraryRow
                        key={record.id}
                        record={record}
                        checking={checking.has(record.id)}
                        job={jobsByMedia.get(record.id) ?? null}
                        settings={settings}
                        selected={selected.has(record.id)}
                        focused={focused === record.id}
                        onToggle={() => toggle(record.id)}
                        onFocus={() => setFocused(record.id)}
                        onDetails={() => showDetails(record)}
                        onDownload={(options) => void downloadRecords([record], options)}
                        onHide={(hidden) => hide([record], hidden)}
                        onPreview={() => setOpened(record)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <aside className="hidden xl:block" aria-label="Selected item">
            <div className="sticky top-20 max-h-[calc(100vh-12rem)] overflow-y-auto rounded-lg border border-line bg-surface">
              {focusedRecord ? (
                <>
                  {canPreview(focusedRecord) ? <PreviewView record={focusedRecord} /> : null}
                  <DetailsView
                    record={focusedRecord}
                    actions={
                      focusedRecord.capability === 'direct' ? (
                        <>
                          <Button
                            variant="primary"
                            icon={Download}
                            onClick={() => void downloadRecords([focusedRecord])}
                          >
                            Download
                          </Button>
                          <Button
                            onClick={() => void downloadRecords([focusedRecord], { saveAs: true })}
                          >
                            Download as…
                          </Button>
                        </>
                      ) : null
                    }
                  />
                </>
              ) : (
                <p className="p-6 text-[13px] text-muted">
                  Select an item to see its preview and details.
                </p>
              )}
            </div>
          </aside>
        </div>
      )}
      {opened ? (
        <Sheet title={mediaName(opened)} onClose={() => setOpened(null)} wide>
          {canPreview(opened) ? <PreviewView record={opened} /> : null}
          <DetailsView record={opened} />
        </Sheet>
      ) : null}
    </div>
  );
}

function LibraryRow({
  record,
  checking,
  job,
  settings,
  selected,
  focused,
  onToggle,
  onFocus,
  onDetails,
  onDownload,
  onHide,
  onPreview,
}: {
  record: LibraryEntry;
  checking: boolean;
  job: DownloadJob | null;
  settings: Settings;
  selected: boolean;
  focused: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onDetails: () => void;
  onDownload: (options?: { saveAs?: boolean; stream?: StreamSelection }) => void;
  onHide: (hidden: boolean) => void;
  onPreview: () => void;
}) {
  const [copied, copy] = useCopy();
  const meta = CATEGORY_META[record.category];
  const url = copyableUrl(record);
  return (
    <li
      className={cx('relative flex items-start gap-3 py-2.5 pr-3 pl-4', focused && 'bg-raised')}
      onClick={onFocus}
    >
      <span
        className={cx(
          'absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r',
          record.capability === 'none' ? 'bg-line-strong' : meta.lane,
        )}
        aria-hidden
      />
      <input
        type="checkbox"
        className="mt-2.5"
        aria-label={`Select ${mediaName(record)}`}
        checked={selected}
        onChange={onToggle}
        onClick={(event) => event.stopPropagation()}
      />
      <button
        type="button"
        className="shrink-0 rounded"
        onClick={canPreview(record) ? onPreview : onDetails}
        aria-label={
          canPreview(record) ? `Preview ${mediaName(record)}` : `Details of ${mediaName(record)}`
        }
      >
        <MediaThumb record={record} loadImages={settings.privacy.loadThumbnails} size="md" />
      </button>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onDetails}
          className="block max-w-full truncate text-left font-medium"
          title={mediaName(record)}
        >
          {mediaName(record)}
        </button>
        <div className="mt-0.5">
          <MediaFacts record={record} />
        </div>
        <p className="mt-0.5 truncate text-[12px] text-faint" title={record.pageUrl}>
          {record.pageTitle || record.pageUrl}
        </p>
        {record.likelyAd ? <p className="text-[11px] text-warning">Likely advertisement</p> : null}
        {record.hidden ? <p className="text-[11px] text-muted">Hidden</p> : null}
        <UnsupportedReason record={record} />
        {record.capability === 'stream' ? (
          <StreamControls
            record={record}
            checking={checking}
            settings={settings}
            onDownload={(stream) => onDownload({ stream })}
          />
        ) : null}
        {job ? <JobStatus job={job} /> : null}
        {copied ? <p className="text-[11px] text-success">Copied</p> : null}
      </div>
      <div
        className="flex shrink-0 items-center gap-0.5"
        onClick={(event) => event.stopPropagation()}
      >
        {record.capability === 'direct' ? (
          <IconButton
            label={`Download ${mediaName(record)}`}
            icon={Download}
            tone="strong"
            onClick={() => onDownload()}
          />
        ) : null}
        <Menu
          label="More actions"
          icon={Ellipsis}
          items={[
            {
              label: 'Download as…',
              icon: Download,
              onSelect: () => onDownload({ saveAs: true }),
              disabled: record.capability !== 'direct',
            },
            { label: 'Preview', icon: Eye, onSelect: onPreview, disabled: !canPreview(record) },
            {
              label: 'Copy media link',
              icon: Link,
              onSelect: () => url && copy('media', url),
              disabled: !url,
            },
            {
              label: 'Open source page',
              icon: ExternalLink,
              onSelect: () => openSourcePage(record),
            },
            { label: 'Details', icon: Info, onSelect: onDetails },
            record.hidden
              ? { label: 'Show again', icon: Eye, onSelect: () => onHide(false) }
              : { label: 'Hide', icon: EyeOff, onSelect: () => onHide(true) },
          ]}
        />
      </div>
    </li>
  );
}
