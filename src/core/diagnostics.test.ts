import { describe, expect, it } from 'vitest';
import type { TabStateResponse } from './api';
import { diagnosticsReport, howToSeeAll, summarizeDiagnostics } from './diagnostics';
import { pageStatus, playerStatus } from './media/status';
import type { MediaRecord, PlayerDetails, PlayerLink, StreamFailure } from './media/types';

let sequence = 0;
function record(overrides: Partial<MediaRecord> = {}): MediaRecord {
  sequence += 1;
  return {
    id: `r${sequence}`,
    key: `k${sequence}`,
    tabId: 1,
    pageKey: 'p',
    pageUrl: 'https://school.test/classroom/secret-lesson?md=private',
    pageTitle: 'Private lesson title',
    frameUrl: null,
    url: `https://cdn.school.test/v/${sequence}.mp4?token=SECRET-TOKEN`,
    category: 'video',
    mime: 'video/mp4',
    container: 'mp4',
    codecs: null,
    width: null,
    height: null,
    duration: null,
    size: null,
    sizeIsEstimate: false,
    bitrate: null,
    methods: ['dom'],
    domSources: ['video'],
    detectedAt: sequence,
    lastSeenAt: sequence,
    capability: 'direct',
    unsupported: null,
    thumbnailUrl: null,
    title: 'Private lesson video',
    filename: 'private-lesson.mp4',
    variants: [],
    likelyAd: false,
    thumbnailOf: null,
    subtitle: null,
    stream: null,
    live: null,
    hidden: false,
    confidence: 1,
    provider: null,
    player: null,
    ...overrides,
  };
}

function player(details: Partial<PlayerDetails>, overrides: Partial<MediaRecord> = {}) {
  return record({
    capability: 'none',
    unsupported: { code: 'embedded-player', message: '' },
    player: {
      kind: 'embed',
      watchUrl: null,
      videoId: null,
      started: null,
      encrypted: false,
      mediaSource: false,
      titleFromPage: false,
      ...details,
    },
    ...overrides,
  });
}

const stream = () =>
  record({
    url: 'https://stream.video.school.test/abc.m3u8?token=SECRET-TOKEN',
    category: 'stream',
    capability: 'stream',
    container: 'm3u8',
    provider: 'skool',
    methods: ['resource-timing'],
    stream: { protocol: 'hls', state: 'pending', error: null, analysis: null, observedSegments: 0 },
  });

/** A stream whose manifest could not be read. */
const failedStream = (failure: Partial<StreamFailure>) => {
  const found = stream();
  return record({
    ...found,
    stream: {
      protocol: 'hls',
      state: 'failed',
      error: 'It did not work.',
      analysis: null,
      observedSegments: 0,
      failure: {
        reason: 'refused',
        status: 403,
        origin: 'https://stream.video.school.test',
        access: true,
        at: 1,
        ...failure,
      },
    },
  });
};

function state(
  records: MediaRecord[],
  overrides: Partial<TabStateResponse> = {},
): TabStateResponse {
  return {
    tabId: 1,
    pageUrl: 'https://school.test/classroom/secret-lesson?md=private',
    pageTitle: 'Private lesson title',
    restricted: false,
    excluded: false,
    incognito: false,
    incognitoBlocked: false,
    hostAccess: 'none',
    autoDetect: false,
    scanned: true,
    records,
    elsewhere: null,
    segmentCount: 0,
    meta: null,
    note: null,
    stats: {
      scanMs: 4,
      elements: 120,
      shadowRoots: 2,
      resourceBufferFull: false,
      startedLate: true,
    },
    diagnostics: {
      frames: [],
      rejected: {},
      lastScanAt: 1_700_000_000_000,
      resourceBufferFull: false,
      startedLate: true,
      detectorFrames: 1,
    },
    ...overrides,
  };
}

const readable = (origins: string[]) => ({
  canReadOrigin: (origin: string) => origins.includes(origin),
});

describe('playerStatus', () => {
  it('asks for access to the frame of an embedded player MediaGrab cannot read', () => {
    const embed = player({}, { url: 'https://player.video.test/e/1' });
    expect(playerStatus(embed, { records: [embed], ...readable([]) })).toBe('permission-required');
    expect(
      playerStatus(embed, { records: [embed], ...readable(['https://player.video.test']) }),
    ).toBe('source-unavailable');
  });

  it('sends YouTube players to the official download method before anything else', () => {
    const youtube = player(
      { videoId: 'MGtest00001' },
      { url: 'https://www.youtube.com/embed/MGtest00001', provider: 'youtube' },
    );
    expect(playerStatus(youtube, { records: [youtube], ...readable([]) })).toBe(
      'official-download',
    );
  });

  it('reports protected, not started and stream-backed element players', () => {
    const element = (details: Partial<PlayerDetails>) =>
      player(
        { kind: 'element', started: false, ...details },
        { url: 'blob:https://school.test/1' },
      );
    const none = { records: [], ...readable([]) };
    expect(playerStatus(element({ encrypted: true, started: true }), none)).toBe('protected');
    expect(playerStatus(element({}), none)).toBe('not-started');
    expect(playerStatus(element({ started: true, mediaSource: true }), none)).toBe(
      'source-unavailable',
    );
    const withStream = { records: [stream()], ...readable([]) };
    expect(playerStatus(element({ started: true, mediaSource: true }), withStream)).toBe('stream');
    // Another player's stream is not what an idle player plays.
    expect(playerStatus(element({}), withStream)).toBe('not-started');
  });

  it('does not send a player to a stream that another one is known to show', () => {
    const playing = (playback: string) =>
      player(
        { kind: 'element', started: true, mediaSource: true },
        { url: 'blob:https://school.test/1', playback },
      );
    const [lesson, interview] = [playing('m1-1'), playing('m2-1')];
    const link: PlayerLink = {
      players: [lesson.id],
      by: 'page',
      content: 'm1-1',
      named: false,
      ad: false,
    };
    const found = { ...stream(), shownBy: link };
    const context = { records: [lesson, interview, found], ...readable([]) };
    expect(playerStatus(lesson, context)).toBe('stream');
    expect(playerStatus(interview, context)).toBe('source-unavailable');
    // The first one goes on to a video whose stream is not found.
    expect(playerStatus({ ...lesson, playback: 'm1-2' }, context)).toBe('source-unavailable');
    const either = { ...link, players: [lesson.id, interview.id], by: null, content: null };
    const unknown = { records: [{ ...found, shownBy: either }], ...readable([]) };
    expect(playerStatus(interview, unknown)).toBe('stream');
  });

  it('says when an embedded player it can read has not started', () => {
    const waiting = player({ started: false });
    expect(playerStatus(waiting, { records: [waiting], canReadOrigin: () => true })).toBe(
      'not-started',
    );
    const unknown = player({ started: null });
    expect(playerStatus(unknown, { records: [unknown], canReadOrigin: () => true })).toBe(
      'source-unavailable',
    );
  });

  it('returns null for media resources', () => {
    expect(playerStatus(record(), { records: [], ...readable([]) })).toBeNull();
  });
});

describe('pageStatus', () => {
  it.each<[string, MediaRecord[], string]>([
    ['nothing', [], 'no-media'],
    ['a direct video', [record()], 'media'],
    ['a stream with its player', [stream(), player({ kind: 'element', started: true })], 'stream'],
    [
      'a refused stream among playlists that are probably its qualities',
      [failedStream({}), { ...stream(), partOf: { stream: null } }],
      'stream-unavailable',
    ],
    ['only images', [record({ category: 'image', container: 'jpg' })], 'media'],
    [
      'an unreadable embed and a YouTube player',
      [
        player({}, { url: 'https://player.video.test/e/1' }),
        player({}, { url: 'https://www.youtube.com/embed/x', provider: 'youtube' }),
      ],
      'permission-required',
    ],
    [
      'a YouTube player among the sounds of its interface',
      [
        record({ category: 'audio', size: 6000, methods: ['network'] }),
        player({}, { url: 'https://www.youtube.com/embed/x', provider: 'youtube' }),
      ],
      'official-download',
    ],
    [
      'an encrypted video',
      [record({ capability: 'none', unsupported: { code: 'encrypted', message: '' } })],
      'protected',
    ],
    [
      'an encrypted stream in an embedded player that can be read',
      [
        record({
          category: 'stream',
          capability: 'none',
          unsupported: { code: 'encrypted', message: '' },
        }),
        player({}, { url: 'https://embed.school.test/v/1' }),
      ],
      'protected',
    ],
  ])('sums up %s', (_, records, expected) => {
    expect(pageStatus({ records, ...readable([]) })).toBe(expected);
  });
});

describe('summarizeDiagnostics', () => {
  it('says that nothing was found when the list leaves out all there is', () => {
    const icon = record({ category: 'image', container: 'png', width: 20, height: 20 });
    const { diagnostics } = state([]);
    const frame = { origin: 'https://learn.school.test', detector: false, access: false };
    const page = state([icon], { diagnostics: { ...diagnostics, frames: [frame] } });
    expect(summarizeDiagnostics(page).status).toBe('media');
    const summary = summarizeDiagnostics(page, true);
    expect(summary).toMatchObject({ status: 'no-media', statusLabel: 'No media detected' });
    // An unknown player may be in a frame.
    expect(summary.rescan).toContain('embedded frame');
    const environment = { extensionVersion: '1.1.0', browser: [], now: new Date(0) };
    expect(diagnosticsReport(page, environment, summary).page.status).toBe('no-media');
    // What is known of a player is said all the same.
    const waiting = player({ kind: 'element', started: false });
    expect(summarizeDiagnostics(state([waiting]), true).status).toBe('not-started');
  });

  it('counts what was found, filtered and rejected', () => {
    const summary = summarizeDiagnostics(
      state(
        [
          stream(),
          record(),
          record({ likelyAd: true }),
          player({ kind: 'element', started: true, mediaSource: true }),
          player({}, { url: 'https://player.video.test/e/1' }),
        ],
        {
          segmentCount: 7,
          diagnostics: {
            frames: [{ origin: 'https://player.video.test', detector: false, access: false }],
            rejected: { 'not-media': 3, 'official-platform': 2, 'piece-of-image': 1 },
            lastScanAt: 1_700_000_000_000,
            resourceBufferFull: false,
            startedLate: true,
            detectorFrames: 1,
          },
        },
      ),
    );
    expect(summary).toMatchObject({
      status: 'stream',
      statusLabel: 'Stream detected',
      pageOrigin: 'https://school.test',
      detector: 'active',
      counts: { players: 2, direct: 2, manifests: 1, unsupported: 0, filtered: 8, segments: 7 },
      methods: { dom: 4, 'resource-timing': 1 },
      frames: [{ origin: 'https://player.video.test', readable: false }],
      playerStatuses: { stream: 1, 'permission-required': 1 },
    });
    expect(summary.rejections.map(({ label, count }) => `${label}: ${count}`)).toEqual([
      'Not a media type: 3',
      'Platform media served only to its own player: 2',
      'Piece of an image, loaded by a script: 1',
    ]);
    expect(summary.rescan).toMatch(/Allow access/);
  });

  it('says why media that is listed cannot be saved', () => {
    const unchecked = stream();
    if (unchecked.stream) unchecked.stream.deferred = true;
    const summary = summarizeDiagnostics(
      state([
        record(),
        stream(),
        failedStream({}),
        failedStream({}),
        failedStream({ status: 401 }),
        failedStream({ reason: 'expired', status: null }),
        unchecked,
        record({ capability: 'none', unsupported: { code: 'encrypted', message: '' } }),
        // A player has a status of its own, and a part of a stream is no stream.
        player({}),
        { ...failedStream({}), partOf: { stream: null } },
      ]),
    );
    expect(summary.unavailable).toEqual([
      { reason: 'refused', status: 403, count: 2, label: 'Refused by the server' },
      { reason: 'refused', status: 401, count: 1, label: 'Refused by the server' },
      { reason: 'expired', status: null, count: 1, label: 'Address has expired' },
      expect.objectContaining({ reason: 'unchecked', count: 1 }),
      expect.objectContaining({ reason: 'encrypted', count: 1 }),
    ]);
    expect(summary.counts).toMatchObject({ manifests: 7, parts: 1, filtered: 1 });
    expect(summary.recheck).toBe(true);
    expect(summarizeDiagnostics(state([record(), stream()]))).toMatchObject({
      unavailable: [],
      recheck: false,
    });
  });

  const frames = (origins: string[]) => ({
    diagnostics: {
      frames: origins.map((origin) => ({ origin, detector: false, access: false })),
      rejected: {},
      lastScanAt: 1,
      resourceBufferFull: false,
      startedLate: false,
      detectorFrames: 1,
    },
  });

  it('asks for access only to frames that hold a player needing it', () => {
    const summary = summarizeDiagnostics(
      state(
        [
          player({}, { url: 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef' }),
          player(
            { videoId: 'MGtest00001' },
            { url: 'https://www.youtube-nocookie.com/embed/MGtest00001', provider: 'youtube' },
          ),
        ],
        frames([
          'https://www.loom.com',
          'https://www.youtube-nocookie.com',
          'https://accounts.google.com',
        ]),
      ),
    );
    expect(summary.frames).toMatchObject([
      { origin: 'https://www.loom.com', readable: false, player: 'permission-required' },
      { origin: 'https://www.youtube-nocookie.com', readable: false, player: 'official-download' },
      { origin: 'https://accounts.google.com', readable: false, player: null },
    ]);
    expect(summary.rescan).toMatch(/Allow access/);
  });

  it('does not ask for access to frames without a player when the page has one', () => {
    // A YouTube watch page: its own player, and a sign-in frame.
    const summary = summarizeDiagnostics(
      state(
        [
          player(
            { kind: 'element', started: true, mediaSource: true, videoId: 'MGtest00001' },
            { url: 'blob:https://www.youtube.com/1', provider: 'youtube' },
          ),
        ],
        {
          pageUrl: 'https://www.youtube.com/watch?v=MGtest00001',
          ...frames(['https://accounts.google.com']),
        },
      ),
    );
    expect(summary.status).toBe('official-download');
    expect(summary.frames).toMatchObject([{ origin: 'https://accounts.google.com', player: null }]);
    expect(summary.rescan).toBeNull();
  });

  it('suggests unread frames when nothing was found on the page', () => {
    const summary = summarizeDiagnostics(state([], frames(['https://video.course.test'])));
    expect(summary.status).toBe('no-media');
    expect(summary.rescan).toMatch(/plays inside an embedded frame/);
  });

  it('asks for a reload when the request log was full before detection started', () => {
    const summary = summarizeDiagnostics(
      state([player({ kind: 'element', started: true, mediaSource: true })], {
        diagnostics: {
          frames: [],
          rejected: {},
          lastScanAt: 1,
          resourceBufferFull: true,
          startedLate: true,
          detectorFrames: 1,
        },
      }),
    );
    expect(summary.status).toBe('source-unavailable');
    expect(summary.rescan).toMatch(/more requests than the browser keeps.*reload the page/);
  });

  it('says how a stream is found that the page had loaded before MediaGrab was opened', () => {
    const advice = (startedLate: boolean, access: Partial<TabStateResponse> = {}) => {
      const page = state([player({ kind: 'element', started: true, mediaSource: true })], {
        diagnostics: {
          frames: [],
          rejected: {},
          lastScanAt: 1,
          resourceBufferFull: false,
          startedLate,
          detectorFrames: 1,
        },
        ...access,
      });
      return [howToSeeAll(page), summarizeDiagnostics(page).rescan];
    };
    const [forPlayer, forPage] = advice(true);
    expect(forPlayer).toBe('choose "Detect automatically here", then reload the page');
    expect(forPage).toMatch(/after the page had loaded.*"Detect automatically here"/);
    // The popup offers that button only where it would change something.
    expect(advice(true, { hostAccess: 'site' })[0]).toMatch(/^turn on .* in Settings, then reload/);
    expect(advice(true, { hostAccess: 'site', autoDetect: true })[0]).toBe('reload the page');
    // It has seen all requests: a new scan would not find more.
    expect(advice(false)).toEqual([null, null]);
  });

  it('tells a stream whose server needs access from a player in a frame that does', () => {
    const waiting = summarizeDiagnostics(
      state([failedStream({ reason: 'permission', status: null, access: false })]),
    );
    expect(waiting.status).toBe('permission-required');
    expect(waiting.rescan).toMatch(/server of a stream/);
    expect(waiting.rescan).not.toMatch(/embedded/);
    const embedded = summarizeDiagnostics(state([player({}, { url: 'https://player.test/1' })]));
    expect(embedded.rescan).toMatch(/embedded/);
  });

  it('says that a new address is needed once that of a stream has expired', () => {
    const expired = summarizeDiagnostics(state([failedStream({ reason: 'expired' })]));
    expect(expired.status).toBe('stream-unavailable');
    expect(expired.rescan).toMatch(/expired/);
    // Nothing that the user can do on the page changes the answer of a server that refuses.
    expect(summarizeDiagnostics(state([failedStream({})])).rescan).toBeNull();
  });

  it('reports a page that was not scanned', () => {
    expect(summarizeDiagnostics(state([], { scanned: false }))).toMatchObject({
      detector: 'not-started',
      rescan: 'The page has not been scanned yet.',
    });
  });
});

describe('diagnosticsReport', () => {
  it('contains origins, statuses and counts but nothing from the page itself', () => {
    const report = diagnosticsReport(
      state([
        stream(),
        record(),
        player({}, { url: 'https://player.video.test/e/1?sig=SECRET-SIG' }),
      ]),
      { extensionVersion: '1.0.0', browser: ['Chromium 158'], now: new Date(0) },
    );
    const json = JSON.stringify(report);
    for (const secret of [
      'SECRET-TOKEN',
      'SECRET-SIG',
      'secret-lesson',
      'md=private',
      'Private lesson',
      'private-lesson.mp4',
      '/v/',
      '/e/1',
    ]) {
      expect(json).not.toContain(secret);
    }
    expect(report.page).toMatchObject({ origin: 'https://school.test', status: 'stream' });
    expect(report.items.map((item) => item.host)).toEqual([
      'https://stream.video.school.test',
      'https://cdn.school.test',
      'https://player.video.test',
    ]);
    expect(report.items[0]).toMatchObject({ provider: 'skool', protocol: 'hls' });
  });

  it('tells apart what may stand behind a refusal, still without any address', () => {
    const now = new Date(1_750_000_000_000);
    const signed = (seconds: number) =>
      `https://stream.video.school.test/SECRET-PATH/a.m3u8?expires=${now.getTime() / 1000 + seconds}&signature=SECRET-SIG`;
    const lesson = failedStream({ origin: 'https://edge.school.test' });
    const report = diagnosticsReport(
      state([
        {
          ...lesson,
          url: signed(-5),
          shownBy: { players: [], by: 'page', content: 'SECRET-CONTENT', named: true, ad: false },
        },
        { ...stream(), url: signed(60), partOf: { stream: lesson.id } },
        record({ preview: true, duration: 5 }),
      ]),
      { extensionVersion: '1.1.0', browser: ['Chromium 159'], now },
    );
    expect(report.items).toMatchObject([
      {
        timeLimit: 'passed',
        preview: false,
        stream: {
          state: 'failed',
          failure: {
            reason: 'refused',
            status: 403,
            server: 'https://edge.school.test',
            access: true,
          },
          part: false,
          playerBy: 'page',
        },
      },
      {
        timeLimit: 'ahead',
        stream: { state: 'pending', unchecked: false, failure: null, part: true, playerBy: null },
      },
      { timeLimit: null, preview: true, stream: null },
    ]);
    expect(report.unavailable).toEqual([{ reason: 'refused', status: 403, count: 1 }]);
    const json = JSON.stringify(report);
    expect(json).not.toContain('SECRET');
    expect(json).not.toContain('It did not work.');
    expect(json).not.toContain(lesson.id);
  });
});
