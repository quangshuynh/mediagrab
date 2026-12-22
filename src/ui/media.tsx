import { Ban, Check, FolderOpen, Info, RotateCcw, ShieldAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DownloadStartResponse } from '../core/api';
import { isTerminal } from '../core/download/state';
import type { DownloadJob } from '../core/download/types';
import { PROVIDERS } from '../core/media/providers';
import { selectAudioRendition, selectVideoRendition } from '../core/media/quality';
import type { MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import { classifyScheme, safeExternalUrl, siteDomain } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import {
  formatBitrate,
  formatBytes,
  formatDuration,
  formatEta,
  formatResolution,
  formatSpeed,
} from '../core/util/format';
import { ext } from '../platform/browser';
import { requestOriginAccess } from '../platform/permissions';
import { CATEGORY_META } from './categories';
import { Button, cx, ProgressBar, Select, Spinner } from './components';
import { request } from './hooks';

export function mediaName(record: MediaRecord): string {
  return record.title ?? record.filename;
}

export function formatLabel(record: MediaRecord): string {
  if (record.player) {
    if (record.provider) return PROVIDERS[record.provider].name;
    if (record.player.mediaSource) return 'Media Source';
    return record.player.kind === 'embed' ? 'Embedded player' : 'Player';
  }
  if (record.stream) return record.stream.protocol === 'hls' ? 'HLS' : 'DASH';
  if (record.unsupported?.code === 'blob-url') return 'Media Source';
  return record.container?.toUpperCase() ?? 'Unknown format';
}

/** Small thumbnail: the image itself, a poster, or the category icon. */
export function MediaThumb({
  record,
  loadImages,
  size = 'sm',
}: {
  record: MediaRecord;
  loadImages: boolean;
  size?: 'sm' | 'md';
}) {
  const [failed, setFailed] = useState(false);
  const meta = CATEGORY_META[record.category];
  const source =
    record.thumbnailUrl ??
    (record.category === 'image' && classifyScheme(record.url) !== 'blob' ? record.url : null);
  const dimensions = size === 'sm' ? 'h-9 w-12' : 'h-14 w-20';
  if (!loadImages || !source || failed) {
    return (
      <div
        className={cx(
          dimensions,
          'flex shrink-0 items-center justify-center rounded bg-sunken',
          meta.text,
        )}
      >
        <meta.icon className="size-4" aria-hidden />
      </div>
    );
  }
  return (
    <img
      src={source}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={cx(dimensions, 'shrink-0 rounded bg-sunken object-cover')}
    />
  );
}

/** Known metadata only; nothing is shown for values MediaGrab does not know. */
export function MediaFacts({ record }: { record: MediaRecord }) {
  const facts: string[] = [];
  if (record.width != null || record.height != null)
    facts.push(formatResolution(record.width, record.height));
  if (record.duration != null) facts.push(formatDuration(record.duration));
  if (record.size != null) facts.push(formatBytes(record.size, record.sizeIsEstimate));
  else if (
    record.capability !== 'none' &&
    (record.category === 'video' || record.category === 'audio')
  ) {
    facts.push('Size unknown');
  }
  if (record.subtitle?.language) facts.push(record.subtitle.language);
  if (record.variants.length > 1)
    facts.push(`${record.variants.length} ${record.stream ? 'qualities' : 'sizes'}`);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-muted tabular">
      <span className="rounded bg-sunken px-1.5 py-px text-[11px] font-medium tracking-wide text-ink">
        {formatLabel(record)}
      </span>
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </div>
  );
}

export function canPreview(record: MediaRecord): boolean {
  const scheme = classifyScheme(record.url);
  return (
    (scheme === 'http' || scheme === 'data-media') &&
    (record.category === 'image' || record.category === 'video' || record.category === 'audio') &&
    record.capability === 'direct'
  );
}

export function PreviewView({ record }: { record: MediaRecord }) {
  const [error, setError] = useState(false);
  if (error) {
    return (
      <p className="p-6 text-center text-[13px] text-muted">
        This media cannot be previewed here. Download it to open it in another app.
      </p>
    );
  }
  return (
    <div className="flex items-center justify-center bg-black/90 p-3">
      {record.category === 'image' ? (
        <img
          src={record.url}
          alt={mediaName(record)}
          referrerPolicy="no-referrer"
          onError={() => setError(true)}
          className="max-h-[60vh] max-w-full object-contain"
        />
      ) : record.category === 'video' ? (
        <video
          src={record.url}
          controls
          autoPlay={false}
          preload="metadata"
          onError={() => setError(true)}
          className="max-h-[60vh] max-w-full"
        />
      ) : (
        <audio
          src={record.url}
          controls
          preload="metadata"
          onError={() => setError(true)}
          className="w-full"
        />
      )}
    </div>
  );
}

function methodLabel(record: MediaRecord): string {
  const labels: Record<string, string> = {
    dom: 'Page content',
    network: 'Network request',
    'resource-timing': 'Resource timing',
  };
  return record.methods.map((method) => labels[method] ?? method).join(', ');
}

function playerRows(record: MediaRecord): Array<[string, ReactNode]> {
  const player = record.player;
  if (!player) return [];
  const rows: Array<[string, ReactNode]> = [
    ['Name', mediaName(record)],
    [
      'Player',
      player.kind === 'embed' ? 'Embedded from another page' : 'Media element on the page',
    ],
    ['Provider', record.provider ? PROVIDERS[record.provider].name : 'Not recognised'],
    ['Video ID', player.videoId ?? 'Unknown'],
    [
      'Video page',
      player.watchUrl ? <span className="break-all">{player.watchUrl}</span> : 'Unknown',
    ],
    ['Playback', player.started == null ? 'Unknown' : player.started ? 'Started' : 'Not started'],
    ['Media Source Extensions', player.mediaSource ? 'Yes' : 'No'],
    ['Encrypted (DRM)', player.encrypted ? 'Yes' : 'No'],
    ['Downloadable', `No. ${record.unsupported?.message ?? ''}`],
    ['Detected by', methodLabel(record)],
    ['Detected at', new Date(record.detectedAt).toLocaleString()],
  ];
  if (player.kind === 'embed') {
    rows.push(['Player address', <span className="break-all">{record.url}</span>]);
  }
  rows.push(['Source page', <span className="break-all">{record.pageUrl}</span>]);
  return rows;
}

/** Every field of a record; unknown values read "Unknown". */
export function DetailsView({ record, actions }: { record: MediaRecord; actions?: ReactNode }) {
  const unknown = 'Unknown';
  const rows: Array<[string, ReactNode]> = record.player
    ? playerRows(record)
    : [
        ['Name', mediaName(record)],
        ['File name', record.filename],
        ['Category', CATEGORY_META[record.category].label],
        ['Format', formatLabel(record)],
        [
          'MIME type',
          record.mime
            ? `${record.mime}${record.confidence <= 1 ? ' (from file extension)' : ''}`
            : unknown,
        ],
        ['Codecs', record.codecs ?? unknown],
        ['Resolution', formatResolution(record.width, record.height)],
        ['Duration', formatDuration(record.duration)],
        ['Size', formatBytes(record.size, record.sizeIsEstimate)],
        ['Bitrate', formatBitrate(record.bitrate)],
        [
          'Quality variants',
          record.variants.length > 0
            ? record.variants.map((variant) => variant.label).join(', ')
            : 'None listed',
        ],
        [
          'Downloadable',
          record.capability === 'none'
            ? `No. ${record.unsupported?.message ?? ''}`
            : record.capability === 'stream'
              ? 'Yes, as a stream'
              : 'Yes',
        ],
        ['Detected by', methodLabel(record)],
        ['Detected at', new Date(record.detectedAt).toLocaleString()],
        ['Likely advertisement', record.likelyAd ? 'Yes' : 'No'],
        [
          'Media URL',
          <span className="break-all">
            {record.url.startsWith('data:') ? 'Embedded data URL' : record.url}
          </span>,
        ],
        ['Source page', <span className="break-all">{record.pageUrl}</span>],
      ];
  if (record.frameUrl) rows.push(['Frame', <span className="break-all">{record.frameUrl}</span>]);
  if (record.subtitle) {
    rows.push(['Subtitle language', record.subtitle.language ?? unknown]);
    rows.push(['Subtitle kind', record.subtitle.kind ?? unknown]);
  }
  return (
    <div className="p-4">
      <dl className="grid grid-cols-[130px_1fr] gap-x-4 gap-y-2 text-[13px]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 text-ink wrap-anywhere tabular">{value}</dd>
          </div>
        ))}
      </dl>
      {actions ? <div className="mt-4 flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function UnsupportedReason({ record }: { record: MediaRecord }) {
  if (record.capability !== 'none' || !record.unsupported) return null;
  const Icon = record.unsupported.code === 'encrypted' ? ShieldAlert : Ban;
  return (
    <p className="mt-1 flex items-start gap-1.5 text-[12px] leading-snug text-muted">
      <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{record.unsupported.message}</span>
    </p>
  );
}

export function latestJobsByMedia(jobs: DownloadJob[]): Map<string, DownloadJob> {
  const map = new Map<string, DownloadJob>();
  for (const job of jobs) {
    const id = job.media?.mediaId;
    if (!id) continue;
    const current = map.get(id);
    if (!current || job.createdAt > current.createdAt) map.set(id, job);
  }
  return map;
}

/** With this many segments their number is a steadier measure than their estimated size. */
const MANY_SEGMENTS = 20;

/** Segments fetched, where their number tells more about the progress than the bytes. */
function countedSegments(job: DownloadJob): { done: number; total: number } | null {
  if (job.stream?.phase !== 'fetching') return null;
  const { segmentsDone: done, segmentsTotal: total } = job.stream;
  return total >= MANY_SEGMENTS || (total > 0 && !job.totalBytes) ? { done, total } : null;
}

export function jobPercent(job: DownloadJob): number | null {
  if (job.state === 'completed') return 100;
  if (job.stream?.phase === 'saving') return null;
  const segments = countedSegments(job);
  if (segments) return Math.round((segments.done / segments.total) * 100);
  if (!job.totalBytes) return null;
  return Math.min(100, Math.round((job.bytesReceived / job.totalBytes) * 100));
}

export function JobStatus({ job, compact = false }: { job: DownloadJob; compact?: boolean }) {
  const percent = jobPercent(job);
  const segments = countedSegments(job);
  if (job.state === 'completed') {
    const browserId = job.browserDownloadIds.at(-1);
    return (
      <div className="mt-1 flex items-center gap-2 text-[12px] text-success">
        <Check className="size-3.5" aria-hidden />
        <span>Saved</span>
        {browserId != null ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline"
            onClick={() => ext.downloads.show(browserId)}
          >
            <FolderOpen className="size-3.5" aria-hidden />
            Show in folder
          </button>
        ) : null}
      </div>
    );
  }
  if (job.state === 'failed' || job.state === 'cancelled') {
    return (
      <div className="mt-1 flex items-center gap-2 text-[12px]">
        <span className={job.state === 'failed' ? 'text-danger' : 'text-muted'}>
          {job.state === 'failed' ? (job.error ?? 'Download failed.') : 'Cancelled'}
        </span>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-muted hover:text-ink"
          onClick={() => void request({ type: 'download/action', jobId: job.id, action: 'retry' })}
        >
          <RotateCcw className="size-3.5" aria-hidden />
          Retry
        </button>
      </div>
    );
  }
  const phase =
    job.state === 'queued'
      ? job.error
        ? `Retrying soon: ${job.error}`
        : 'Waiting in queue'
      : job.state === 'paused'
        ? 'Paused'
        : job.state === 'starting'
          ? 'Starting'
          : job.stream?.phase === 'saving'
            ? 'Saving file'
            : job.stream?.phase === 'converting'
              ? 'Creating MP4 file'
              : segments
                ? `Segment ${segments.done} of ${segments.total}`
                : `${formatBytes(job.bytesReceived)}${job.totalBytes ? ` of ${formatBytes(job.totalBytes)}` : ''}`;
  return (
    <div className="mt-1.5">
      <ProgressBar
        label={`Progress of ${job.media?.title ?? job.filename}`}
        value={
          job.state === 'queued'
            ? 0
            : job.state === 'downloading' || job.state === 'paused'
              ? percent
              : null
        }
      />
      <div className="mt-1 flex justify-between gap-2 text-[11px] text-muted tabular">
        <span className="truncate">{phase}</span>
        {!compact && job.state === 'downloading' ? (
          <span className="shrink-0">
            {[percent != null ? `${percent}%` : null, formatSpeed(job.speed), formatEta(job.eta)]
              .filter(Boolean)
              .join('  ')}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export async function startDownloads(
  items: Array<{
    record: MediaRecord;
    variantUrl?: string | null;
    stream?: StreamSelection | null;
  }>,
  saveAs = false,
): Promise<DownloadStartResponse> {
  return request<DownloadStartResponse>({
    type: 'download/start',
    saveAs,
    items: items.map(({ record, variantUrl = null, stream = null }) => ({
      tabId: record.tabId,
      mediaId: record.id,
      variantUrl,
      stream,
    })),
  });
}

/** The address to copy: the media file, or for a player the video's public page. */
export function copyableUrl(record: MediaRecord): string | null {
  if (record.player) {
    if (record.player.watchUrl) return record.player.watchUrl;
    return record.player.kind === 'embed' && classifyScheme(record.url) === 'http'
      ? record.url
      : null;
  }
  return classifyScheme(record.url) === 'http' ? record.url : null;
}

export function openSourcePage(record: MediaRecord): void {
  const url = safeExternalUrl(record.pageUrl);
  if (url) void ext.tabs.create({ url });
}

/**
 * Track selection for an analysed stream. Defaults follow the user's quality
 * and audio preferences; separate audio is chosen automatically when the
 * selected video has none.
 */
export function StreamControls({
  record,
  settings,
  onDownload,
}: {
  record: MediaRecord;
  settings: Settings;
  onDownload: (selection: StreamSelection) => void;
}) {
  const stream = record.stream;
  const analysis = stream?.analysis ?? null;
  const requested = useRef(false);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [audioId, setAudioId] = useState<string | null>(null);
  const [subtitleId, setSubtitleId] = useState<string>('none');

  useEffect(() => {
    if (!stream || stream.state !== 'pending' || requested.current) return;
    requested.current = true;
    void request({ type: 'stream/analyze', tabId: record.tabId, mediaId: record.id }).catch(
      () => undefined,
    );
  }, [record.id, record.tabId, stream]);

  const defaults = useMemo(() => {
    if (!analysis) return { video: null, audio: null };
    const video = selectVideoRendition(analysis.video, settings.downloads.preferredVideoQuality);
    const audio =
      !video || !video.hasMuxedAudio
        ? selectAudioRendition(
            analysis.audio,
            settings.downloads.preferredAudioFormat,
            navigator.language,
          )
        : null;
    return { video, audio };
  }, [analysis, settings.downloads.preferredAudioFormat, settings.downloads.preferredVideoQuality]);

  if (!stream) return null;
  if (stream.state === 'pending' || stream.state === 'analyzing') {
    return (
      <p className="mt-1 flex items-center gap-2 text-[12px] text-muted">
        <Spinner className="size-3.5" />
        Reading the stream manifest
      </p>
    );
  }
  if (stream.state === 'failed') {
    const host = siteDomain(record.url);
    return (
      <div className="mt-1 text-[12px]">
        <p className="text-danger">{stream.error ?? 'The manifest could not be read.'}</p>
        <div className="mt-1 flex gap-3">
          <button
            type="button"
            className="text-muted hover:text-ink"
            onClick={() =>
              void request({ type: 'stream/analyze', tabId: record.tabId, mediaId: record.id })
            }
          >
            Try again
          </button>
          {host ? (
            <button
              type="button"
              className="text-muted hover:text-ink"
              onClick={() =>
                void requestOriginAccess([record.url]).then((granted) => {
                  if (granted)
                    void request({
                      type: 'stream/analyze',
                      tabId: record.tabId,
                      mediaId: record.id,
                    });
                })
              }
            >
              Allow access to {host}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  if (stream.state !== 'ready' || !analysis) return null;

  const video = analysis.video.find((rendition) => rendition.id === videoId) ?? defaults.video;
  const needsAudio = !video || !video.hasMuxedAudio;
  const audio =
    analysis.audio.find((rendition) => rendition.id === audioId) ??
    (needsAudio ? defaults.audio : null);
  const separateTracks = Boolean(video && audio && !video.hasMuxedAudio);

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {analysis.video.length > 0 ? (
        <Select
          label="Video quality"
          value={video?.id ?? ''}
          onChange={(value) => setVideoId(value)}
          options={analysis.video.map((rendition) => ({
            value: rendition.id,
            label: `${rendition.label}${rendition.estimatedSize ? `  ≈ ${formatBytes(rendition.estimatedSize)}` : ''}`,
          }))}
          className="h-7 max-w-[170px] text-[12px]"
        />
      ) : null}
      {analysis.audio.length > 0 && needsAudio ? (
        <Select
          label="Audio track"
          value={audio?.id ?? ''}
          onChange={(value) => setAudioId(value)}
          options={analysis.audio.map((rendition) => ({
            value: rendition.id,
            label: rendition.label,
          }))}
          className="h-7 max-w-[130px] text-[12px]"
        />
      ) : null}
      {analysis.subtitles.length > 0 ? (
        <Select
          label="Subtitles"
          value={subtitleId}
          onChange={setSubtitleId}
          options={[
            { value: 'none', label: 'No subtitles' },
            ...analysis.subtitles.map((rendition) => ({
              value: rendition.id,
              label: rendition.label,
            })),
          ]}
          className="h-7 max-w-[130px] text-[12px]"
        />
      ) : null}
      <Button
        variant="primary"
        className="h-7 px-2.5 text-[12px]"
        onClick={() =>
          onDownload({
            videoId: video?.id ?? null,
            audioId: audio?.id ?? null,
            subtitleId: subtitleId === 'none' ? null : subtitleId,
          })
        }
      >
        Download
      </Button>
      {separateTracks ? (
        <p className="flex w-full items-start gap-1.5 text-[11px] leading-snug text-muted">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
          Video and audio are separate tracks in this stream. MediaGrab joins them into one MP4 file
          when their formats allow it, and otherwise saves two files.
        </p>
      ) : null}
    </div>
  );
}

export function isActiveJob(job: DownloadJob): boolean {
  return !isTerminal(job.state);
}
