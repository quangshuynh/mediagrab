import {
  Ban,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  FileDown,
  Globe,
  Info,
  Link,
  Lock,
  PanelsTopLeft,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Stethoscope,
  TriangleAlert,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GrabNote, ScanResponse, TabStateResponse } from '../core/api';
import {
  howToSeeAll,
  statusContext,
  summarizeDiagnostics,
  type DiagnosticsSummary,
} from '../core/diagnostics';
import type { DownloadJob } from '../core/download/types';
import { groupAssets, membersOf, type Asset } from '../core/media/assets';
import {
  countAssets,
  countHidden,
  filterAssets,
  filterOptionsFromSettings,
  sortAssets,
  type CategoryFilter,
  type SortKey,
} from '../core/media/filter';
import {
  playerStatus,
  type PageStatus as PageStatusCode,
  type PlayerStatus,
} from '../core/media/status';
import { currentFirst, mediaInScope, type ListedMedia, type MediaScope } from '../core/media/scope';
import { MEDIA_CATEGORIES, type MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import { siteDomain } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import { formatSpeed } from '../core/util/format';
import { ext } from '../platform/browser';
import { openManager } from '../platform/pages';
import { requestSiteAccess } from '../platform/permissions';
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
import {
  Button,
  cx,
  EmptyState,
  IconButton,
  Menu,
  ProgressBar,
  Select,
  Sheet,
  Spinner,
} from '../ui/components';
import { DiagnosticsView } from '../ui/diagnostics';
import { request, useBackground, useCopy, useSettings, useTheme } from '../ui/hooks';
import { Logo } from '../ui/Logo';
import {
  canPreview,
  copyableUrl,
  DetailsView,
  isActiveJob,
  jobPercent,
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
import { openExternal, PlayerNotice } from '../ui/players';
import { StreamAccessNotice, StreamControls, useStreamChecks } from '../ui/streams';
import { useFittingHeight } from './height';

const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'relevance', label: 'Best first' },
  { value: 'size', label: 'Largest' },
  { value: 'resolution', label: 'Highest resolution' },
  { value: 'duration', label: 'Longest' },
  { value: 'detected', label: 'Newest' },
  { value: 'name', label: 'Name' },
];

const SCOPE_OPTIONS: ReadonlyArray<{ value: MediaScope; label: string }> = [
  { value: 'page', label: 'This page' },
  { value: 'site', label: 'This site' },
  { value: 'all', label: 'All pages' },
];

async function resolveTabId(): Promise<number | null> {
  // `?tab=<id>` lets the popup be opened as a page for a specific tab (testing, screenshots).
  const fromQuery = new URLSearchParams(location.search).get('tab');
  if (fromQuery && /^\d+$/.test(fromQuery)) return Number(fromQuery);
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

interface ScanResult {
  request: number;
  result: ScanResponse;
}

/** Something to know that no entry of the list says. */
type Notice = Pick<GrabNote, 'tone' | 'message'>;

export function PopupApp() {
  const { settings, loaded } = useSettings();
  useTheme(settings.appearance.theme);
  const [tabId, setTabId] = useState<number | null | undefined>(undefined);
  const [scanRequest, setScanRequest] = useState(0);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [scope, setScope] = useState<MediaScope>('page');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('relevance');
  const [showHidden, setShowHidden] = useState(false);
  const [sheet, setSheet] = useState<
    { kind: 'preview' | 'details'; record: MediaRecord } | { kind: 'diagnostics' } | null
  >(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const height = useFittingHeight();

  useEffect(() => {
    void resolveTabId().then(setTabId);
  }, []);

  const { tabState, jobs, library } = useBackground(
    { tabId: tabId ?? null, downloads: true, library: scope !== 'page' },
    tabId != null,
  );

  // What became of something that was saved from the browser's menu is said here, once.
  const note = tabState?.note ?? null;
  const [shownNote, setShownNote] = useState<number | null>(null);
  if (note && note.at !== shownNote) {
    setShownNote(note.at);
    setNotice(note);
  }
  useEffect(() => {
    if (note && tabId != null) void request({ type: 'tab/note-seen', tabId });
  }, [note, tabId]);

  const runScan = useCallback(() => setScanRequest((value) => value + 1), []);

  useEffect(() => {
    if (tabId == null) return;
    let cancelled = false;
    // Opening the popup is no reason to ask a server again that has refused.
    void request<ScanResponse>({ type: 'tab/scan', tabId, recheck: scanRequest > 0 })
      .catch((error: unknown): ScanResponse => ({
        ok: false,
        reason: 'error',
        message: error instanceof Error ? error.message : 'Scan failed.',
      }))
      .then((result) => {
        if (!cancelled) setScanResult({ request: scanRequest, result });
      });
    return () => {
      cancelled = true;
    };
  }, [tabId, scanRequest]);
  const scan =
    scanResult && scanResult.request === scanRequest
      ? ({ status: 'done', result: scanResult.result } as const)
      : ({ status: 'scanning' } as const);

  const filterOptions = useMemo(
    () => filterOptionsFromSettings(settings, { category, query, showHidden }),
    [settings, category, query, showHidden],
  );
  const records = useMemo(
    () => new Map((tabState?.records ?? []).map((record) => [record.id, record])),
    [tabState],
  );
  const list = useMemo(
    () => groupAssets<ListedMedia>(tabState ? mediaInScope(scope, tabState, library) : []),
    [scope, tabState, library],
  );
  const counts = useMemo(() => countAssets(list, filterOptions), [list, filterOptions]);
  const onThisPage = useMemo(
    () => countAssets(groupAssets([...records.values()]), filterOptionsFromSettings(settings)).all,
    [records, settings],
  );
  const shown = useMemo(() => {
    const { assets, unassigned } = filterAssets(list, filterOptions);
    const sorted = sortAssets(assets, sort, sort === 'name' ? 'asc' : 'desc');
    const isCurrent = (record: MediaRecord) => records.has(record.id);
    return {
      assets: sort === 'relevance' ? currentFirst(sorted, isCurrent) : sorted,
      // Those of other pages are not worth a line: nothing says what they are.
      unassigned: unassigned.filter(isCurrent),
    };
  }, [list, filterOptions, sort, records]);
  const [rowLimit, moreRows] = useRowLimit(shown.assets.length);
  // A page that was left is not a reason to ask its servers for anything.
  const checking = useStreamChecks(
    shown.assets.map((asset) => asset.primary).filter((record) => !record.earlier),
  );
  const isEmpty = shown.assets.length === 0 && shown.unassigned.length === 0;
  const hiddenCount = countHidden(list);
  const jobsByMedia = useMemo(() => latestJobsByMedia(jobs), [jobs]);
  const summary = useMemo(
    () => (tabState ? summarizeDiagnostics(tabState, onThisPage === 0) : null),
    [tabState, onThisPage],
  );
  const context = useMemo(() => (tabState ? statusContext(tabState) : null), [tabState]);
  const openDiagnostics = useCallback(() => setSheet({ kind: 'diagnostics' }), []);

  const download = useCallback(
    (record: MediaRecord, options: { saveAs?: boolean; stream?: StreamSelection } = {}) => {
      void startDownloads(
        [{ record, stream: options.stream ?? null }],
        options.saveAs ?? settings.downloads.saveAs,
      )
        .then(({ errors: [error], alreadyQueued }) => {
          if (error) setNotice({ tone: 'problem', message: error.message });
          else if (alreadyQueued.length > 0) {
            setNotice({ tone: 'info', message: 'This is already in the download queue.' });
          }
        })
        .catch((error: unknown) =>
          setNotice({
            tone: 'problem',
            message: error instanceof Error ? error.message : 'Download failed.',
          }),
        );
    },
    [settings.downloads.saveAs],
  );

  const hide = useCallback((asset: Asset, hidden: boolean) => {
    const mediaIds = membersOf(asset).map((record) => record.id);
    void request({
      type: 'media/set-hidden',
      tabId: asset.primary.tabId,
      mediaIds,
      hidden,
    });
  }, []);

  const scanning =
    scan.status === 'scanning' || (scan.status === 'done' && scan.result.ok && !tabState?.scanned);

  return (
    <div className="flex w-[420px] flex-col bg-canvas text-[13px] text-ink" style={{ height }}>
      <header className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <Logo className="size-6" />
        <span className="flex-1 text-[15px] font-semibold tracking-tight">MediaGrab</span>
        <IconButton
          label="Scan the page again"
          icon={RefreshCw}
          onClick={runScan}
          disabled={tabId == null}
        />
        <div className="relative">
          <IconButton
            label="Open the media manager"
            icon={PanelsTopLeft}
            onClick={() => void openManager(jobs.some(isActiveJob) ? 'downloads' : 'library')}
          />
          {jobs.some(isActiveJob) ? (
            <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-action px-1 text-center text-[10px] leading-4 font-semibold text-action-ink tabular">
              {jobs.filter(isActiveJob).length}
            </span>
          ) : null}
        </div>
        <IconButton
          label="Settings"
          icon={SettingsIcon}
          onClick={() => void openManager('settings')}
        />
      </header>

      <PageStatus
        tabState={tabState}
        settings={settings}
        total={onThisPage}
        summary={summary}
        onDiagnostics={openDiagnostics}
      />

      {renderBody()}

      {notice ? (
        <div
          role={notice.tone === 'problem' ? 'alert' : 'status'}
          className="flex items-start gap-2 border-t border-line bg-surface px-3 py-2 text-[12px]"
        >
          {notice.tone === 'problem' ? (
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
          ) : (
            <Info className="mt-px size-3.5 shrink-0 text-muted" aria-hidden />
          )}
          <span className="flex-1">{notice.message}</span>
          <button
            type="button"
            className="text-muted hover:text-ink"
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      <QueueFooter jobs={jobs} />

      {sheet?.kind === 'diagnostics' && tabState && summary ? (
        <Sheet title="Diagnostics" onClose={() => setSheet(null)}>
          <DiagnosticsView state={tabState} summary={summary} onRescan={runScan} />
        </Sheet>
      ) : sheet && sheet.kind !== 'diagnostics' ? (
        <Sheet title={mediaName(sheet.record)} onClose={() => setSheet(null)}>
          {sheet.kind === 'preview' ? (
            <PreviewView record={sheet.record} />
          ) : (
            <DetailsView
              record={sheet.record}
              actions={
                sheet.record.capability === 'direct' ? (
                  <Button variant="primary" icon={Download} onClick={() => download(sheet.record)}>
                    Download
                  </Button>
                ) : null
              }
            />
          )}
        </Sheet>
      ) : null}
    </div>
  );

  /** What to say about where an entry comes from, unless it is on the page in front. */
  function placeOf(record: ListedMedia): string | null {
    if (records.has(record.id)) return null;
    return record.earlier ? 'Earlier page' : 'Other tab';
  }

  function renderBody() {
    if (tabId === null) {
      return (
        <EmptyState icon={Info} title="No active tab">
          Open MediaGrab from a browser tab with a web page.
        </EmptyState>
      );
    }
    if (!loaded || tabId === undefined) return <LoadingList />;
    if (scan.status === 'done' && !scan.result.ok)
      return <ScanProblem result={scan.result} tabState={tabState} onRetry={runScan} />;
    if (tabState?.restricted)
      return (
        <ScanProblem
          result={{ ok: false, reason: 'restricted', message: '' }}
          tabState={tabState}
          onRetry={runScan}
        />
      );
    const isUnfiltered = !query && category === 'all';
    if (scanning && isEmpty && isUnfiltered && scope === 'page') return <LoadingList />;
    if (isEmpty && isUnfiltered && scope === 'page') {
      const elsewhere = tabState?.elsewhere;
      return (
        <EmptyState
          icon={Search}
          title="No media found on this page"
          actions={
            <>
              {elsewhere ? (
                <Button onClick={() => setScope(elsewhere === 'site' ? 'site' : 'all')}>
                  {elsewhere === 'site' ? 'Show media of this site' : 'Show media of all pages'}
                </Button>
              ) : null}
              <Button icon={RefreshCw} onClick={runScan}>
                Scan again
              </Button>
              <Button icon={Stethoscope} onClick={openDiagnostics} disabled={!tabState}>
                Diagnostics
              </Button>
              {hiddenCount > 0 ? (
                <Button onClick={() => setShowHidden(true)}>Show {hiddenCount} hidden</Button>
              ) : null}
            </>
          }
        >
          {summary?.rescan ? <span className="mb-2 block text-ink">{summary.rescan}</span> : null}
          If the page loads media when you press play, start playback and scan again. Small images
          below the size limit in Settings are not listed.
        </EmptyState>
      );
    }
    return (
      <>
        <CategoryLanes counts={counts} value={category} onChange={setCategory} />
        <div className="flex items-center gap-2 border-b border-line bg-surface px-3 pb-2">
          <label className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-2 left-2 size-4 text-faint"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search media by name or link"
              className="h-8 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-[13px] placeholder:text-faint"
            />
          </label>
          <Select label="Show media of" value={scope} onChange={setScope} options={SCOPE_OPTIONS} />
          <Select label="Sort" value={sort} onChange={setSort} options={SORT_OPTIONS} />
        </div>
        <StreamAccessNotice records={[...shown.assets.flatMap(membersOf), ...shown.unassigned]} />
        {isEmpty ? (
          <EmptyState icon={Search} title={isUnfiltered ? 'No media found yet' : 'Nothing matches'}>
            {isUnfiltered
              ? 'Media of the pages you open with MediaGrab is listed here.'
              : 'Try another search or category.'}
          </EmptyState>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
            <ul className="divide-y divide-line" aria-label="Detected media">
              {shown.assets.slice(0, rowLimit).map((asset) => (
                <MediaRow
                  key={asset.id}
                  asset={asset}
                  place={placeOf(asset.primary)}
                  status={
                    context && records.has(asset.id)
                      ? playerStatus(asset.player ?? asset.primary, context)
                      : null
                  }
                  seeAll={tabState && howToSeeAll(tabState)}
                  note={playerNote(asset, (id) => records.get(id))}
                  checking={checking.has(asset.id)}
                  jobs={jobsByMedia}
                  settings={settings}
                  onDownload={download}
                  onHide={hide}
                  onOpen={(kind) => setSheet({ kind, record: shownRecord(asset) })}
                  onRescan={runScan}
                />
              ))}
            </ul>
            {moreRows}
            <UnassignedPlaylists
              records={shown.unassigned}
              settings={settings}
              jobs={jobsByMedia}
              onDownload={download}
            />
          </div>
        )}
        {hiddenCount > 0 ? (
          <button
            type="button"
            onClick={() => setShowHidden((value) => !value)}
            className="border-t border-line bg-surface px-3 py-1.5 text-left text-[12px] text-muted hover:text-ink"
          >
            {showHidden
              ? 'Hide hidden items'
              : `${hiddenCount} hidden ${hiddenCount === 1 ? 'item' : 'items'}`}
          </button>
        ) : null}
      </>
    );
  }
}

const STATUS_TONE: Record<PageStatusCode, string> = {
  'no-media': 'bg-faint',
  media: 'bg-success',
  stream: 'bg-success',
  player: 'bg-faint',
  'permission-required': 'bg-warning',
  'not-started': 'bg-warning',
  'stream-unavailable': 'bg-danger',
  'source-unavailable': 'bg-faint',
  'official-download': 'bg-faint',
  protected: 'bg-danger',
};

function PageStatus({
  tabState,
  settings,
  total,
  summary,
  onDiagnostics,
}: {
  tabState: TabStateResponse | null;
  settings: Settings;
  total: number;
  summary: DiagnosticsSummary | null;
  onDiagnostics: () => void;
}) {
  const domain = tabState?.pageUrl ? siteDomain(tabState.pageUrl) : null;
  const canAsk = tabState?.pageUrl && domain && !tabState.restricted && !tabState.excluded;
  return (
    <div className="border-b border-line bg-surface px-3 pt-2 pb-2">
      <div className="flex items-baseline gap-2">
        <span className="max-w-[45%] shrink-0 truncate font-semibold" title={domain ?? undefined}>
          {domain ?? 'This page'}
        </span>
        <span
          className="min-w-0 flex-1 truncate text-muted"
          title={tabState?.pageTitle ?? undefined}
        >
          {tabState?.pageTitle ?? ''}
        </span>
        <span className="shrink-0 text-muted tabular">{total > 0 ? `${total} found` : ''}</span>
      </div>
      {tabState && canAsk ? (
        <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
          {tabState.autoDetect ? (
            <>
              <span className="size-1.5 rounded-full bg-success" aria-hidden />
              <span>Detecting automatically on {domain}</span>
            </>
          ) : tabState.hostAccess !== 'none' ? (
            <>
              <span className="size-1.5 rounded-full bg-faint" aria-hidden />
              <span>
                {settings.detection.autoDetect
                  ? 'Not on your list of sites to detect on'
                  : 'Automatic detection is off in Settings'}
              </span>
            </>
          ) : (
            <>
              <span className="size-1.5 rounded-full bg-faint" aria-hidden />
              <span className="flex-1">Scanned when you open MediaGrab</span>
              <button
                type="button"
                className="font-medium text-ink underline-offset-2 hover:underline"
                onClick={() => void requestSiteAccess(tabState.pageUrl ?? '')}
              >
                Detect automatically here
              </button>
            </>
          )}
        </div>
      ) : null}
      {summary && tabState?.scanned && !tabState.restricted ? (
        <div className="mt-1 flex items-center gap-2 text-[12px]">
          <span className={cx('size-1.5 rounded-full', STATUS_TONE[summary.status])} aria-hidden />
          <span className="flex-1 font-medium" data-page-status={summary.status}>
            {summary.statusLabel}
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline"
            onClick={onDiagnostics}
          >
            <Stethoscope className="size-3.5" aria-hidden />
            Diagnostics
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Buttons that narrow the list to one category; they wrap when the counts need more room. */
function CategoryLanes({
  counts,
  value,
  onChange,
}: {
  counts: Record<CategoryFilter, number>;
  value: CategoryFilter;
  onChange: (value: CategoryFilter) => void;
}) {
  const categories: CategoryFilter[] = ['all', ...MEDIA_CATEGORIES];
  return (
    <div
      role="group"
      aria-label="Media categories"
      className="flex flex-wrap gap-0.5 bg-surface px-2.5 pt-2 pb-2"
    >
      {categories.map((category) => {
        const meta = category === 'all' ? null : CATEGORY_META[category];
        const selected = value === category;
        return (
          <button
            key={category}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(category)}
            className={cx(
              'flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[12px] transition-colors',
              selected ? 'bg-action text-action-ink' : 'text-muted hover:bg-raised hover:text-ink',
            )}
          >
            {meta ? (
              <span
                className={cx(
                  'h-3 w-[3px] rounded-full',
                  counts[category] > 0 ? meta.lane : 'bg-line-strong',
                )}
                aria-hidden
              />
            ) : null}
            <span>{meta ? meta.plural : 'All'}</span>
            <span className="tabular">{counts[category]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** What a player says itself, even when the stream that it shows is listed. */
const SPEAKS_FOR_ITSELF = new Set<PlayerStatus>(['protected', 'official-download']);

function MediaRow({
  asset,
  place,
  status,
  seeAll,
  note,
  checking,
  jobs,
  settings,
  onDownload,
  onHide,
  onOpen,
  onRescan,
}: {
  asset: Asset;
  /** Set when it is not on the page in front. */
  place: string | null;
  /** Set when there is a player: what MediaGrab can tell about the video it shows. */
  status: PlayerStatus | null;
  /** How MediaGrab would see what the page loaded before it came. */
  seeAll: string | null;
  /** Which player shows the stream. */
  note: string | null;
  checking: boolean;
  jobs: ReadonlyMap<string, DownloadJob>;
  settings: Settings;
  onDownload: (
    record: MediaRecord,
    options?: { saveAs?: boolean; stream?: StreamSelection },
  ) => void;
  onHide: (asset: Asset, hidden: boolean) => void;
  onOpen: (kind: 'preview' | 'details') => void;
  onRescan: () => void;
}) {
  const [copied, copy] = useCopy();
  const record = shownRecord(asset);
  const player = asset.player ?? record;
  const watchUrl = player.player?.watchUrl ?? null;
  const job = jobs.get(record.id);
  const meta = CATEGORY_META[record.category];
  const url = copyableUrl(record);
  const unsupported = record.capability === 'none';
  return (
    <li className="relative flex gap-2.5 py-2 pr-2 pl-3.5">
      <span
        className={cx(
          'absolute top-2 bottom-2 left-0 w-[3px] rounded-r',
          unsupported ? 'bg-line-strong' : meta.lane,
        )}
        aria-hidden
      />
      <button
        type="button"
        className="shrink-0 self-start rounded"
        onClick={() => onOpen(canPreview(record) ? 'preview' : 'details')}
        aria-label={
          canPreview(record) ? `Preview ${mediaName(record)}` : `Details of ${mediaName(record)}`
        }
      >
        <MediaThumb record={record} loadImages={settings.privacy.loadThumbnails} />
      </button>
      <div className="min-w-0 flex-1">
        <div
          className={cx('truncate font-medium', unsupported && 'text-muted')}
          title={mediaName(record)}
        >
          {mediaName(record)}
        </div>
        <div className="mt-0.5">
          <MediaFacts record={record} />
        </div>
        {place ? <PageNote record={record} mark={place} /> : null}
        {record.likelyAd ? (
          <p className="mt-0.5 text-[11px] text-warning">Likely advertisement</p>
        ) : null}
        {record.hidden ? <p className="mt-0.5 text-[11px] text-muted">Hidden</p> : null}
        {status && (!asset.player || SPEAKS_FOR_ITSELF.has(status)) ? (
          <PlayerNotice record={player} status={status} seeAll={seeAll} onRescan={onRescan} />
        ) : (
          <UnsupportedReason record={record} />
        )}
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
        {copied ? <p className="mt-0.5 text-[11px] text-success">Copied</p> : null}
      </div>
      <div className="flex shrink-0 items-start gap-0.5">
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
              label: 'Download',
              icon: Download,
              onSelect: () => onDownload(record),
              disabled: record.capability !== 'direct',
            },
            {
              label: 'Download as…',
              icon: FileDown,
              onSelect: () => onDownload(record, { saveAs: true }),
              disabled: record.capability !== 'direct',
            },
            {
              label: 'Preview',
              icon: Eye,
              onSelect: () => onOpen('preview'),
              disabled: !canPreview(record),
            },
            {
              label: record.player ? 'Copy video link' : 'Copy media link',
              icon: Link,
              onSelect: () => url && copy('media', url),
              disabled: !url,
            },
            ...(watchUrl
              ? [
                  {
                    label: 'Open video page',
                    icon: ExternalLink,
                    onSelect: () => openExternal(watchUrl),
                  },
                ]
              : []),
            { label: 'Copy page link', icon: Copy, onSelect: () => copy('page', record.pageUrl) },
            {
              label: 'Open source page',
              icon: ExternalLink,
              onSelect: () => openSourcePage(record),
            },
            { label: 'Details', icon: Info, onSelect: () => onOpen('details') },
            record.hidden
              ? { label: 'Show again', icon: Eye, onSelect: () => onHide(asset, false) }
              : { label: 'Hide', icon: EyeOff, onSelect: () => onHide(asset, true) },
          ]}
        />
      </div>
    </li>
  );
}

function ScanProblem({
  result,
  tabState,
  onRetry,
}: {
  result: Extract<ScanResponse, { ok: false }>;
  tabState: TabStateResponse | null;
  onRetry: () => void;
}) {
  switch (result.reason) {
    case 'restricted':
      return (
        <EmptyState icon={Lock} title="This page can't be scanned">
          Browsers do not let extensions read their own pages, extension stores or local files. Open
          MediaGrab on a website instead.
        </EmptyState>
      );
    case 'excluded':
      return (
        <EmptyState
          icon={Ban}
          title="This site is excluded"
          actions={
            <Button icon={SettingsIcon} onClick={() => void openManager('settings')}>
              Edit site rules
            </Button>
          }
        >
          You asked MediaGrab never to scan{' '}
          {tabState?.pageUrl ? siteDomain(tabState.pageUrl) : 'this site'}.
        </EmptyState>
      );
    case 'incognito':
      return (
        <EmptyState
          icon={EyeOff}
          title="Off in private windows"
          actions={
            <Button icon={SettingsIcon} onClick={() => void openManager('settings')}>
              Open settings
            </Button>
          }
        >
          MediaGrab does not work in private windows unless you turn that on in Settings.
        </EmptyState>
      );
    case 'no-access':
      return (
        <EmptyState
          icon={Globe}
          title="MediaGrab can't read this page yet"
          actions={
            <>
              {tabState?.pageUrl ? (
                <Button
                  variant="primary"
                  onClick={() =>
                    void requestSiteAccess(tabState.pageUrl ?? '').then(
                      (granted) => granted && onRetry(),
                    )
                  }
                >
                  Allow on this site
                </Button>
              ) : null}
              <Button icon={RefreshCw} onClick={onRetry}>
                Try again
              </Button>
            </>
          }
        >
          Access is granted when you click the MediaGrab button. If you opened this panel another
          way, allow access to the site.
        </EmptyState>
      );
    case 'error':
      return (
        <EmptyState
          icon={TriangleAlert}
          title="Scanning failed"
          actions={
            <Button icon={RefreshCw} onClick={onRetry}>
              Try again
            </Button>
          }
        >
          {result.message}
        </EmptyState>
      );
  }
}

function LoadingList() {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-surface"
      aria-busy="true"
      aria-label="Scanning the page"
    >
      <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
        <Spinner className="size-3.5" />
        Scanning the page
      </div>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="flex gap-2.5 border-t border-line px-3.5 py-2.5">
          <div className="h-9 w-12 animate-pulse rounded bg-sunken" />
          <div className="flex-1 space-y-2 pt-1">
            <div className="h-3 w-3/5 animate-pulse rounded bg-sunken" />
            <div className="h-2.5 w-2/5 animate-pulse rounded bg-sunken" />
          </div>
        </div>
      ))}
    </div>
  );
}

function QueueFooter({ jobs }: { jobs: DownloadJob[] }) {
  const active = jobs.filter(isActiveJob);
  if (active.length === 0) return null;
  const downloading = active.filter((job) => job.state === 'downloading');
  const percents = downloading.map(jobPercent).filter((value): value is number => value != null);
  const average =
    percents.length > 0
      ? Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length)
      : null;
  const speed = downloading.reduce((sum, job) => sum + (job.speed ?? 0), 0);
  return (
    <button
      type="button"
      onClick={() => void openManager('downloads')}
      className="border-t border-line bg-surface px-3 py-2 text-left hover:bg-raised"
    >
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="font-medium">
          {downloading.length > 0 ? `Downloading ${downloading.length}` : 'Waiting'}
          {active.length > downloading.length
            ? `, ${active.length - downloading.length} queued`
            : ''}
        </span>
        <span className="text-muted tabular">
          {[average != null ? `${average}%` : null, formatSpeed(speed)].filter(Boolean).join('  ')}
        </span>
      </div>
      <div className="mt-1.5">
        <ProgressBar label="Progress of running downloads" value={average} />
      </div>
    </button>
  );
}
