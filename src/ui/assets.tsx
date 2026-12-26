import { ChevronRight, Download, MonitorPlay } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { DownloadJob } from '../core/download/types';
import { durationOf, type Asset } from '../core/media/assets';
import { documentOf } from '../core/media/records';
import type { MediaRecord } from '../core/media/types';
import type { StreamSelection } from '../core/messages';
import type { Settings } from '../core/settings/settings';
import { formatList, formatResolution } from '../core/util/format';
import { Button, cx, IconButton } from './components';
import { formatLabel, JobStatus, MediaFacts, mediaName } from './media';
import { StreamControls } from './streams';

/** What a list shows of an entry: facts that only its player or cover picture has are filled in. */
export function shownRecord(asset: Asset): MediaRecord {
  const { primary, player, cover } = asset;
  return {
    ...primary,
    duration: durationOf(asset),
    thumbnailUrl: primary.thumbnailUrl ?? player?.thumbnailUrl ?? cover?.url ?? null,
  };
}

/**
 * Which player shows a stream and how sure that is; null when nothing is known.
 * `find` looks up a player that is listed on its own.
 */
export function playerNote(
  { primary, player }: Asset,
  find: (id: string) => MediaRecord | undefined,
): string | null {
  const link = primary.stream ? primary.shownBy : null;
  if (!link) return null;
  if (player) {
    if (link.by === 'length') return "Same length as the video in the page's player.";
    if (link.by === 'only') return "Probably the video in the page's player: no other was found.";
    return "Shown in the page's player.";
  }
  const names = link.players.flatMap((id) => {
    const found = find(id);
    // Players of the page that the tab shows now may have the same number.
    return found && documentOf(found) === documentOf(primary) ? [mediaName(found)] : [];
  });
  if (names.length === 0) return null;
  if (link.by) return "Shown earlier in the page's player.";
  return names.length === 1
    ? `Possibly the video in this player: ${names[0]}.`
    : `Belongs to one of these players, but the page does not say to which: ${formatList(names)}.`;
}

export function PlayerNote({ note, shown }: { note: string; shown: boolean }) {
  return (
    <p
      className="mt-1 flex items-start gap-1.5 text-[12px] leading-snug text-muted"
      data-player-status={shown ? 'stream' : undefined}
    >
      <MonitorPlay className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{note}</span>
    </p>
  );
}

/** The page an entry was found on, marked when it is not the one that is open. */
export function PageNote({ record, mark }: { record: MediaRecord; mark: string | null }) {
  return (
    <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[12px] text-faint">
      {mark ? (
        <span
          className="shrink-0 rounded border border-line px-1 text-[11px] text-muted"
          data-place
        >
          {mark}
        </span>
      ) : null}
      <span className="truncate" title={record.pageUrl}>
        {record.pageTitle || record.pageUrl}
      </span>
    </p>
  );
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** One line on what lies beneath an entry, such as "Subtitles: English and German". */
export function extrasOf({ primary, alternatives, subtitles, cover, parts }: Asset): string[] {
  const formats = [...new Set(alternatives.map(formatLabel))];
  const versions = formats.includes(formatLabel(primary))
    ? `Also in ${plural(alternatives.length, 'other version')}`
    : `Also as ${formatList(formats)}`;
  const isChapters = ({ subtitle }: MediaRecord) => subtitle?.kind?.toLowerCase() === 'chapters';
  const languages = subtitles
    .filter((record) => !isChapters(record))
    .map((record) => record.subtitle?.label ?? record.subtitle?.language ?? mediaName(record));
  return [
    ...(alternatives.length > 0 ? [versions] : []),
    ...(languages.length > 0 ? [`Subtitles: ${formatList([...new Set(languages)])}`] : []),
    ...(subtitles.some(isChapters) ? ['Chapters'] : []),
    ...(cover ? ['Cover picture'] : []),
    ...(parts.length > 0 ? [plural(parts.length, 'more playlist')] : []),
  ];
}

/** Files of one video often have the same name: says which of them it is. */
function fileLabel(record: MediaRecord): string {
  const { width, height } = record;
  const size = width == null && height == null ? '' : ` ${formatResolution(width, height)}`;
  return `${mediaName(record)}, ${formatLabel(record)}${size}`;
}

type OnDownload = (record: MediaRecord, options?: { stream?: StreamSelection }) => void;

interface RelatedProps {
  settings: Settings;
  jobs: ReadonlyMap<string, DownloadJob>;
  onDownload: OnDownload;
}

/** A line that opens to single files and playlists, each with its own way to save it. */
function RelatedMedia({
  summary,
  records,
  hint,
  settings,
  jobs,
  onDownload,
}: RelatedProps & { summary: string[]; records: MediaRecord[]; hint?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-1 text-[12px]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-start gap-1 text-left text-muted hover:text-ink"
      >
        <ChevronRight
          className={cx('mt-px size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
          aria-hidden
        />
        <span className="flex min-w-0 flex-wrap gap-x-2.5">
          {summary.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </span>
      </button>
      {open ? (
        <div id={id} className="mt-1 ml-[7px] border-l border-line pl-3">
          {hint ? <p className="py-1 leading-snug text-muted">{hint}</p> : null}
          <ul>
            {records.map((record) => (
              <li key={record.id} className="flex items-start gap-2 py-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate" title={mediaName(record)}>
                    {mediaName(record)}
                  </p>
                  <MediaFacts record={record} />
                  {record.capability === 'stream' ? (
                    <StreamControls
                      record={record}
                      checking={false}
                      settings={settings}
                      onDownload={(stream) => onDownload(record, { stream })}
                    />
                  ) : null}
                  <RelatedJob job={jobs.get(record.id)} />
                </div>
                {record.capability === 'direct' ? (
                  <IconButton
                    label={`Download ${fileLabel(record)}`}
                    icon={Download}
                    onClick={() => onDownload(record)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function RelatedJob({ job }: { job: DownloadJob | undefined }) {
  return job ? <JobStatus job={job} compact /> : null;
}

/** The other formats, subtitles, cover picture and playlists of an entry. */
export function AssetExtras({ asset, ...props }: RelatedProps & { asset: Asset }) {
  const summary = extrasOf(asset);
  if (summary.length === 0) return null;
  const { alternatives, subtitles, cover, parts } = asset;
  return (
    <RelatedMedia
      {...props}
      summary={summary}
      records={[...alternatives, ...subtitles, ...(cover ? [cover] : []), ...parts]}
      hint={
        parts.length > 0
          ? 'The playlists are probably qualities or sound of this stream, as the player loaded them.'
          : undefined
      }
    />
  );
}

/** Playlists that are probably qualities of streams in the list, when it is unknown of which. */
export function UnassignedPlaylists({
  records,
  ...props
}: RelatedProps & { records: MediaRecord[] }) {
  if (records.length === 0) return null;
  return (
    <div className="px-3.5 pt-1 pb-2" data-unassigned={records.length}>
      <RelatedMedia
        {...props}
        records={records}
        summary={[plural(records.length, 'more playlist')]}
        hint="These are probably qualities or sound of the streams in this list. The page does not say of which one."
      />
    </div>
  );
}

const ROWS_AT_ONCE = 60;

/**
 * Long lists are drawn a part at a time. Returns how many rows to draw, and what
 * to put after them: a button that also presses itself when it comes into view.
 */
export function useRowLimit(total: number): [number, React.ReactNode] {
  const [limit, setLimit] = useState(ROWS_AT_ONCE);
  const more = () => setLimit((value) => value + ROWS_AT_ONCE);
  const rest = total - limit;
  return [limit, rest > 0 ? <MoreRows key={limit} rest={rest} onMore={more} /> : null];
}

function MoreRows({ rest, onMore }: { rest: number; onMore: () => void }) {
  const button = useRef<HTMLDivElement>(null);
  const press = useRef(onMore);
  useEffect(() => {
    press.current = onMore;
  });
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) press.current();
    });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={button} className="flex justify-center p-3">
      <Button onClick={onMore}>Show {Math.min(rest, ROWS_AT_ONCE)} more</Button>
    </div>
  );
}
