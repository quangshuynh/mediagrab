import { Globe, Info } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { selectAudioRendition, selectVideoRendition } from '../core/media/quality';
import type { MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import { siteDomain } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import { needsAccess } from '../core/streaming/failure';
import { formatBytes } from '../core/util/format';
import { deliveryAccessPatterns, requestPatterns, sitesOfPatterns } from '../platform/permissions';
import { Button, Select, Spinner } from './components';
import { request } from './hooks';

/** The first streams of a list, about as many as it shows at once, are checked by themselves. */
const MAX_AUTOMATIC_CHECKS = 8;

function checkStream(record: MediaRecord, automatic = false): Promise<unknown> {
  return request({
    type: 'stream/analyze',
    tabId: record.tabId,
    mediaId: record.id,
    ...(automatic ? { automatic } : {}),
  }).catch(() => undefined);
}

/**
 * Has the manifests of the first streams in a list read, so that their
 * qualities can be chosen. Returns the ids of the streams this is done for; the
 * others are read when the user asks.
 */
export function useStreamChecks(records: MediaRecord[]): ReadonlySet<string> {
  const asked = useRef(new Set<string>());
  const first = records
    .filter((record) => record.stream && record.capability === 'stream')
    .slice(0, MAX_AUTOMATIC_CHECKS);
  useEffect(() => {
    for (const record of first) {
      if (record.stream?.state !== 'pending' || record.stream.deferred) {
        // It may be pending again, once there is access or a new address.
        asked.current.delete(record.id);
      } else if (!asked.current.has(record.id)) {
        asked.current.add(record.id);
        void checkStream(record, true);
      }
    }
  });
  return new Set(first.map((record) => record.id));
}

function listed(names: string[]): string {
  const shown = names.slice(0, 3);
  const rest = names.length - shown.length;
  const all = rest > 0 ? [...shown, `${rest} more`] : shown;
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
}

/** One question for access to all servers whose streams MediaGrab cannot read without it. */
export function StreamAccessNotice({ records }: { records: MediaRecord[] }) {
  const waiting = records.filter((record) => needsAccess(record.stream));
  if (waiting.length === 0) return null;
  const patterns = deliveryAccessPatterns(
    waiting.map((record) => ({
      url: record.stream?.failure?.origin ?? record.url,
      pageUrl: record.pageUrl,
    })),
  );
  return (
    <div
      className="flex items-center gap-2.5 border-b border-line bg-raised px-3 py-2 text-[12px]"
      data-access-notice
    >
      <Globe className="size-4 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 leading-snug">
        MediaGrab needs access to{' '}
        <span className="font-medium">{listed(sitesOfPatterns(patterns))}</span> to read{' '}
        {waiting.length === 1 ? 'a stream' : `${waiting.length} streams`} listed here.
      </p>
      <Button
        className="h-7 px-2.5 text-[12px]"
        onClick={() => void requestPatterns(patterns).catch(() => false)}
      >
        Allow access
      </Button>
    </div>
  );
}

const actionClass = 'text-muted underline-offset-2 hover:text-ink hover:underline';

/**
 * Track selection for an analysed stream. Defaults follow the user's quality
 * and audio preferences; separate audio is chosen automatically when the
 * selected video has none.
 */
export function StreamControls({
  record,
  checking,
  settings,
  onDownload,
}: {
  record: MediaRecord;
  /** The list has this stream checked by itself (see `useStreamChecks`). */
  checking: boolean;
  settings: Settings;
  onDownload: (selection: StreamSelection) => void;
}) {
  const stream = record.stream;
  const analysis = stream?.analysis ?? null;
  const [videoId, setVideoId] = useState<string | null>(null);
  const [audioId, setAudioId] = useState<string | null>(null);
  const [subtitleId, setSubtitleId] = useState<string>('none');

  if (!stream) return null;
  if (stream.state === 'pending' && stream.deferred) {
    return (
      <p className="mt-1 text-[12px] text-muted">
        Not checked: {siteDomain(record.url)} refused other streams of this page.{' '}
        <button type="button" className={actionClass} onClick={() => void checkStream(record)}>
          Check anyway
        </button>
      </p>
    );
  }
  if (stream.state === 'pending' && !checking) {
    return (
      <div className="mt-1.5">
        <Button className="h-7 px-2.5 text-[12px]" onClick={() => void checkStream(record)}>
          Check stream
        </Button>
      </div>
    );
  }
  if (stream.state === 'pending' || stream.state === 'analyzing') {
    return (
      <p className="mt-1 flex items-center gap-2 text-[12px] text-muted">
        <Spinner className="size-3.5" />
        Reading the stream manifest
      </p>
    );
  }
  if (stream.state === 'failed') {
    return (
      <div className="mt-1 text-[12px]" data-stream-failure={stream.failure?.reason ?? 'unknown'}>
        <p className={needsAccess(stream) ? 'text-muted' : 'text-danger'}>
          {stream.error ?? 'The manifest could not be read.'}
        </p>
        {stream.failure?.reason === 'permission' ? null : (
          <button
            type="button"
            className={`mt-1 ${actionClass}`}
            onClick={() => void checkStream(record)}
          >
            Check again
          </button>
        )}
      </div>
    );
  }
  if (stream.state !== 'ready' || !analysis) return null;

  const { preferredVideoQuality, preferredAudioFormat } = settings.downloads;
  const video =
    analysis.video.find((rendition) => rendition.id === videoId) ??
    selectVideoRendition(analysis.video, preferredVideoQuality);
  const needsAudio = !video || !video.hasMuxedAudio;
  const audio =
    analysis.audio.find((rendition) => rendition.id === audioId) ??
    (needsAudio
      ? selectAudioRendition(
          analysis.audio,
          preferredAudioFormat,
          navigator.language,
          video?.audioGroupId,
        )
      : null);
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
