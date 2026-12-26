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
import { groupAssets, membersOf, type Asset } from '../core/media/assets';
import {
  filterAssets,
  filterOptionsFromSettings,
  sortAssets,
  type CategoryFilter,
  type SortKey,
} from '../core/media/filter';
import { currentFirst } from '../core/media/scope';
import { MEDIA_CATEGORIES, type MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import { pageAddress, siteDomain } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import {
  AssetExtras,
  PageNote,
  PlayerNote,
  playerNote,
  shownRecord,
  UnassignedPlaylists,
  useRowLimit,
} from '../ui/assets';
import { CATEGORY_META } from '../ui/categories';
import { Button, cx, EmptyState, IconButton, Menu, Notice, Select, Sheet } from '../ui/components';
import { request, useCopy } from '../ui/hooks';
import {
  canPreview,
  copyableUrl,
  describeStart,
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

type GroupBy = 'site' | 'page' | 'type' | 'none';
type Pages = 'all' | 'open' | 'earlier';
type Entry = Asset<LibraryEntry>;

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

const isOnOpenPage = (record: LibraryEntry) => !record.earlier;

/** What an entry is grouped under: a key, and a name when that is something else. */
function groupOf(record: LibraryEntry, groupBy: GroupBy): [key: string, name?: string] {
  switch (groupBy) {
    case 'site':
      return [siteDomain(record.pageUrl) ?? 'Other'];
    case 'page':
      return [pageAddress(record.pageUrl), record.pageTitle || record.pageUrl];
    case 'type':
      return [CATEGORY_META[record.category].plural];
    case 'none':
      return ['All detected media'];
  }
}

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
  const [pages, setPages] = useState<Pages>('all');
  const [groupBy, setGroupBy] = useState<GroupBy>('site');
  const [sort, setSort] = useState<SortKey>('relevance');
  const [showHidden, setShowHidden] = useState(false);
  const [showAds, setShowAds] = useState(settings.detection.showLikelyAds);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const [opened, setOpened] = useState<MediaRecord | null>(null);
  const jobsByMedia = useMemo(() => latestJobsByMedia(jobs), [jobs]);

  const byId = useMemo(() => new Map(records.map((record) => [record.id, record])), [records]);
  const list = useMemo(
    () =>
      groupAssets(
        pages === 'all'
          ? records
          : records.filter((record) => record.earlier === (pages === 'earlier')),
      ),
    [records, pages],
  );
  const { visible, unassigned } = useMemo(() => {
    const options = filterOptionsFromSettings(settings, { query, category, showHidden, showAds });
    const shown = filterAssets(list, options);
    const direction = sort === 'name' || sort === 'type' ? 'asc' : 'desc';
    const sorted = sortAssets(shown.assets, sort, direction);
    return {
      visible: sort === 'relevance' ? currentFirst(sorted, isOnOpenPage) : sorted,
      unassigned: shown.unassigned,
    };
  }, [list, settings, query, category, showHidden, showAds, sort]);

  const groups = useMemo(() => {
    const map = new Map<string, { name: string; items: Entry[] }>();
    for (const asset of visible) {
      const [key, name = key] = groupOf(asset.primary, groupBy);
      const group = map.get(key) ?? { name, items: [] };
      group.items.push(asset);
      map.set(key, group);
    }
    return [...map].map(([key, group]) => ({ key, ...group }));
  }, [visible, groupBy]);

  const [rowLimit, moreRows] = useRowLimit(visible.length);
  const drawn = useMemo(() => {
    let room = rowLimit;
    return groups.flatMap((group) => {
      const rows = group.items.slice(0, Math.max(0, room));
      room -= rows.length;
      return rows.length > 0 ? [{ ...group, rows }] : [];
    });
  }, [groups, rowLimit]);

  // A page that was left is not a reason to ask its servers for anything.
  const checking = useStreamChecks(visible.map((asset) => asset.primary).filter(isOnOpenPage));
  const selectedAssets = visible.filter((asset) => selected.has(asset.id));
  const focusedAsset = visible.find((asset) => asset.id === focused);
  const focusedRecord = focusedAsset ? shownRecord(focusedAsset) : null;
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
    const unread = downloadable.filter(
      ({ stream }) => stream && stream.state !== 'ready' && stream.state !== 'unsupported',
    ).length;
    if (unread > 0) {
      setMessage({
        tone: 'info',
        text: `Reading ${unread === 1 ? 'the stream' : `${unread} streams`} before downloading…`,
      });
    }
    try {
      const response = await startDownloads(
        downloadable.map((record) => ({ record, stream: options.stream })),
        options.saveAs ?? settings.downloads.saveAs,
      );
      setMessage({
        tone: response.errors.length > 0 ? 'danger' : 'info',
        text: describeStart(response, items.length - downloadable.length),
      });
      setSelected(new Set());
    } catch (error) {
      setMessage({
        tone: 'danger',
        text: error instanceof Error ? error.message : 'Download failed.',
      });
    }
  };

  const hide = (items: Entry[], hidden: boolean) => {
    const byTab = new Map<number, string[]>();
    for (const record of items.flatMap(membersOf))
      byTab.set(record.tabId, [...(byTab.get(record.tabId) ?? []), record.id]);
    for (const [tabId, mediaIds] of byTab)
      void request({ type: 'media/set-hidden', tabId, mediaIds, hidden });
    setSelected(new Set());
  };

  return (
    <div>
      <PageHeader
        title="Detected media"
        description={
          settings.privacy.keepEarlierMedia
            ? 'Media found in your open tabs, and on the pages they showed before. It disappears when its tab closes.'
            : 'Media found in your open tabs. Items disappear when their tab closes or shows another page.'
        }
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
          label="Pages"
          value={pages}
          onChange={setPages}
          options={[
            { value: 'all', label: 'All pages' },
            { value: 'open', label: 'Open pages' },
            { value: 'earlier', label: 'Earlier pages' },
          ]}
        />
        <Select
          label="Group by"
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: 'site', label: 'Group by website' },
            { value: 'page', label: 'Group by page' },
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

      {selectedAssets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-raised px-6 py-2">
          <span className="text-[13px] font-medium">{selectedAssets.length} selected</span>
          <Button
            variant="primary"
            icon={Download}
            onClick={() => void downloadRecords(selectedAssets.map((asset) => asset.primary))}
          >
            Download selected
          </Button>
          <Button icon={EyeOff} onClick={() => hide(selectedAssets, true)}>
            Hide
          </Button>
          <Button variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : null}

      <StreamAccessNotice records={[...visible.flatMap(membersOf), ...unassigned]} />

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

      {visible.length === 0 && unassigned.length === 0 ? (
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
            {drawn.map(({ key, name, items, rows }) => {
              const allSelected = items.every((asset) => selected.has(asset.id));
              return (
                <section
                  key={key}
                  aria-label={name}
                  className="overflow-hidden rounded-lg border border-line bg-surface"
                >
                  <header className="flex items-center gap-3 border-b border-line bg-raised px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select all in ${name}`}
                      checked={allSelected}
                      onChange={() =>
                        setSelected((current) => {
                          const next = new Set(current);
                          for (const { id } of items) {
                            if (allSelected) next.delete(id);
                            else next.add(id);
                          }
                          return next;
                        })
                      }
                    />
                    <h2 className="min-w-0 flex-1 truncate font-semibold" title={name}>
                      {name}
                    </h2>
                    <span className="text-[12px] text-muted tabular">{items.length}</span>
                  </header>
                  <ul className="divide-y divide-line">
                    {rows.map((asset) => (
                      <LibraryRow
                        key={asset.id}
                        asset={asset}
                        note={playerNote(asset, (id) => byId.get(id))}
                        checking={checking.has(asset.id)}
                        jobs={jobsByMedia}
                        settings={settings}
                        selected={selected.has(asset.id)}
                        focused={focused === asset.id}
                        onToggle={() => toggle(asset.id)}
                        onFocus={() => setFocused(asset.id)}
                        onDetails={() => showDetails(shownRecord(asset))}
                        onDownload={(record, options) => void downloadRecords([record], options)}
                        onHide={(hidden) => hide([asset], hidden)}
                        onPreview={() => setOpened(asset.primary)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
            {moreRows}
            <UnassignedPlaylists
              records={unassigned}
              settings={settings}
              jobs={jobsByMedia}
              onDownload={(record, options) => void downloadRecords([record], options)}
            />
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
  asset,
  note,
  checking,
  jobs,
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
  asset: Entry;
  /** Which player shows the stream. */
  note: string | null;
  checking: boolean;
  jobs: ReadonlyMap<string, DownloadJob>;
  settings: Settings;
  selected: boolean;
  focused: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onDetails: () => void;
  onDownload: (
    record: MediaRecord,
    options?: { saveAs?: boolean; stream?: StreamSelection },
  ) => void;
  onHide: (hidden: boolean) => void;
  onPreview: () => void;
}) {
  const [copied, copy] = useCopy();
  const record = shownRecord(asset);
  const job = jobs.get(record.id);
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
        <PageNote record={record} mark={asset.primary.earlier ? 'Earlier page' : null} />
        {record.likelyAd ? <p className="text-[11px] text-warning">Likely advertisement</p> : null}
        {record.hidden ? <p className="text-[11px] text-muted">Hidden</p> : null}
        <UnsupportedReason record={record} />
        {note ? <PlayerNote note={note} shown={asset.player != null} /> : null}
        {record.capability === 'stream' ? (
          <StreamControls
            record={record}
            checking={checking}
            settings={settings}
            onDownload={(stream) => onDownload(record, { stream })}
          />
        ) : null}
        {job ? <JobStatus job={job} /> : null}
        <AssetExtras asset={asset} settings={settings} jobs={jobs} onDownload={onDownload} />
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
            onClick={() => onDownload(record)}
          />
        ) : null}
        <Menu
          label="More actions"
          icon={Ellipsis}
          items={[
            {
              label: 'Download as…',
              icon: Download,
              onSelect: () => onDownload(record, { saveAs: true }),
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
