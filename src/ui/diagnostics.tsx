import { Copy, FileDown, Globe, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HostAccess, TabStateResponse } from '../core/api';
import {
  diagnosticsReport,
  type DetectorState,
  type DiagnosticsSummary,
  type FrameSummary,
} from '../core/diagnostics';
import { STATUS_LABELS, type PlayerStatus } from '../core/media/status';
import type { DetectionMethod } from '../core/media/types';
import { browserVersions, ext } from '../platform/browser';
import { Button, buttonClass, Notice } from './components';
import { useCopy } from './hooks';
import { allowAndRescan } from './players';

const DETECTOR_LABELS: Record<DetectorState, string> = {
  active: 'Running',
  'not-started': 'Not started yet',
  blocked: 'Off on this page',
};

const ACCESS_LABELS: Record<HostAccess, string> = {
  none: 'Only when you click MediaGrab',
  site: 'Always on this site',
  all: 'All sites',
};

const METHOD_LABELS: Record<DetectionMethod, string> = {
  dom: 'Page content',
  network: 'Network requests',
  'resource-timing': 'Resource timing',
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The shareable report as formatted JSON: statuses, counts and origins only. */
export function useDiagnosticsReport(
  state: TabStateResponse,
  summary: DiagnosticsSummary,
): string | null {
  const [browser, setBrowser] = useState<string[] | null>(null);
  useEffect(() => {
    void browserVersions()
      .catch(() => [])
      .then(setBrowser);
  }, []);
  return useMemo(
    () =>
      browser
        ? JSON.stringify(
            diagnosticsReport(
              state,
              { extensionVersion: ext.runtime.getManifest().version, browser, now: new Date() },
              summary,
            ),
            null,
            2,
          )
        : null,
    [state, summary, browser],
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink tabular">{children}</dd>
    </div>
  );
}

function foundText({ counts }: DiagnosticsSummary): string {
  return [
    plural(counts.direct, 'file'),
    plural(counts.manifests - counts.parts, 'stream'),
    plural(counts.players, 'player'),
  ].join(', ');
}

/** What was left out of the list, naming only the kinds that occurred. */
export function filteredText(counts: DiagnosticsSummary['counts']): string {
  const items = counts.filtered - counts.segments - counts.parts;
  const left = [
    ...(items > 0
      ? [plural(items, 'ad, thumbnail or hidden item', 'ads, thumbnails or hidden items')]
      : []),
    ...(counts.parts > 0
      ? [plural(counts.parts, 'playlist of another stream', 'playlists of other streams')]
      : []),
    ...(counts.segments > 0 ? [plural(counts.segments, 'stream fragment')] : []),
  ];
  return left.length > 0 ? left.join(', ') : 'None';
}

/** Items of one kind, with how many there are. */
function CountedList({
  title,
  items,
}: {
  title: string;
  items: Array<{ key: string; label: string; count: number }>;
}) {
  if (items.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">
        {title}
      </h3>
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li key={item.key} className="flex justify-between gap-2">
            <span>{item.label}</span>
            <span className="text-muted tabular">{item.count}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Whether MediaGrab reads a frame, and whether allowing its site could help. */
export function FrameState({ frame, onRescan }: { frame: FrameSummary; onRescan: () => void }) {
  if (frame.readable) return <span className="text-[12px] text-success">Readable</span>;
  // Access would not change what MediaGrab can do with this player.
  if (frame.player && frame.player !== 'permission-required') {
    return <span className="text-[12px] text-muted">{STATUS_LABELS[frame.player]}</span>;
  }
  return (
    <>
      {frame.player == null ? (
        <span className="text-[12px] text-muted">No player found</span>
      ) : null}
      <button
        type="button"
        className="inline-flex items-center gap-1 text-[12px] font-medium text-ink underline-offset-2 hover:underline"
        onClick={() => void allowAndRescan([frame.origin], onRescan)}
      >
        <Globe className="size-3.5" aria-hidden />
        Allow
      </button>
    </>
  );
}

/**
 * Why MediaGrab found (or did not find) media on the page: detector and
 * permission state, embedded frames, what was found and filtered, and what
 * to try next. The report it exports never contains page content.
 */
export function DiagnosticsView({
  state,
  summary,
  onRescan,
}: {
  state: TabStateResponse;
  summary: DiagnosticsSummary;
  onRescan: () => void;
}) {
  const report = useDiagnosticsReport(state, summary);
  const [copied, copy] = useCopy();
  const methods = Object.entries(summary.methods) as Array<[DetectionMethod, number]>;
  const players = Object.entries(summary.playerStatuses) as Array<[PlayerStatus, number]>;
  return (
    <div className="space-y-4 p-4 text-[13px]" data-page-status={summary.status}>
      <div>
        <p className="text-[15px] font-semibold">{summary.statusLabel}</p>
        {summary.rescan ? (
          <p className="mt-1 leading-relaxed text-muted">{summary.rescan}</p>
        ) : null}
      </div>

      <dl className="grid grid-cols-[130px_1fr] gap-x-4 gap-y-2">
        <Row label="Page">{summary.pageOrigin ?? 'Unknown'}</Row>
        <Row label="Detector">{DETECTOR_LABELS[summary.detector]}</Row>
        <Row label="Site access">{ACCESS_LABELS[summary.permission]}</Row>
        <Row label="Last scan">
          {summary.lastScanAt ? new Date(summary.lastScanAt).toLocaleTimeString() : 'Not yet'}
        </Row>
        <Row label="Found">{foundText(summary)}</Row>
        {players.length > 0 ? (
          <Row label="Players">
            {players.map(([status, count]) => `${STATUS_LABELS[status]}: ${count}`).join(', ')}
          </Row>
        ) : null}
        <Row label="Filtered">{filteredText(summary.counts)}</Row>
        <Row label="Found by">
          {methods.length > 0
            ? methods.map(([method, count]) => `${METHOD_LABELS[method]} ${count}`).join(', ')
            : 'Nothing yet'}
        </Row>
      </dl>

      <CountedList
        title="Not available"
        items={summary.unavailable.map(({ reason, status, label, count }) => ({
          key: `${reason} ${status}`,
          label: status == null ? label : `${label} (HTTP ${status})`,
          count,
        }))}
      />

      {summary.frames.length > 0 ? (
        <section>
          <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">
            Embedded frames
          </h3>
          <ul className="divide-y divide-line rounded-md border border-line">
            {summary.frames.map((frame) => (
              <li key={frame.origin} className="flex items-center gap-2 px-2.5 py-1.5">
                <span className="min-w-0 flex-1 truncate" title={frame.origin}>
                  {frame.origin}
                </span>
                <FrameState frame={frame} onRescan={onRescan} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <CountedList
        title="Not listed"
        items={summary.rejections.map((entry) => ({ ...entry, key: entry.reason }))}
      />

      {summary.resourceBufferFull && summary.startedLate ? (
        <Notice tone="warning">
          The page had already made more requests than the browser keeps for extensions when
          MediaGrab started, so earlier media may not be visible to it.
        </Notice>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button icon={RefreshCw} onClick={onRescan}>
          {summary.recheck ? 'Scan and check again' : 'Scan again'}
        </Button>
        <Button icon={Copy} disabled={!report} onClick={() => report && copy('report', report)}>
          {copied === 'report' ? 'Copied' : 'Copy report'}
        </Button>
        {report ? (
          <a
            href={`data:application/json;charset=utf-8,${encodeURIComponent(report)}`}
            download="mediagrab-diagnostics.json"
            className={buttonClass()}
          >
            <FileDown className="size-4" aria-hidden />
            Save report
          </a>
        ) : null}
      </div>
      <p className="text-[12px] leading-relaxed text-muted">
        The report lists statuses, counts and site origins only. It contains no page or media
        addresses, titles, file names, cookies or other page content.
      </p>
    </div>
  );
}
