// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { analyzeDash, parseDashManifest, parseIsoDuration, planDashRepresentation } from './dash';
import { StreamError } from './hls';

const NUMBER_TEMPLATE = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT9.5S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-live:2011">
  <BaseURL>media/</BaseURL>
  <Period id="p0">
    <AdaptationSet id="1" contentType="video" mimeType="video/mp4" segmentAlignment="true">
      <SegmentTemplate initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg-$Number%05d$.m4s" startNumber="1" timescale="1000" duration="4000"/>
      <Representation id="v720" bandwidth="2500000" width="1280" height="720" codecs="avc1.64001f"/>
      <Representation id="v360" bandwidth="700000" width="640" height="360" codecs="avc1.4d401e"/>
    </AdaptationSet>
    <AdaptationSet id="2" contentType="audio" mimeType="audio/mp4" lang="en">
      <Representation id="a128" bandwidth="128000" codecs="mp4a.40.2">
        <SegmentTemplate initialization="audio/init.mp4" media="audio/$Number$.m4s" startNumber="0" timescale="48000" duration="192000"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

const TIMELINE = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="v1" bandwidth="1000000" width="854" height="480">
        <SegmentTemplate timescale="90000" initialization="init-$RepresentationID$.mp4" media="chunk-$RepresentationID$-$Time$.m4s">
          <SegmentTimeline>
            <S t="0" d="360000" r="1"/>
            <S d="180000"/>
          </SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

const SINGLE_FILE = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1M">
  <Period>
    <AdaptationSet mimeType="video/webm">
      <Representation id="full" bandwidth="900000" width="1280" height="720">
        <BaseURL>https://cdn.example.com/full.webm</BaseURL>
        <SegmentBase indexRange="300-900"><Initialization range="0-299"/></SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="text" mimeType="text/vtt" lang="de">
      <Representation id="sub-de" bandwidth="256"><BaseURL>subs/de.vtt</BaseURL></Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

const PROTECTED = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="PT5S">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>
      <Representation id="v" bandwidth="1000"/>
    </AdaptationSet>
  </Period>
</MPD>`;

const LIVE = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z">
  <Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1000"/></AdaptationSet></Period>
</MPD>`;

describe('parseIsoDuration', () => {
  it.each([
    ['PT9.5S', 9.5],
    ['PT1H2M3S', 3723],
    ['P1DT2H', 93600],
    ['PT0S', 0],
    ['garbage', null],
  ])('%s -> %s', (value, expected) => {
    expect(parseIsoDuration(value)).toBe(expected);
  });
});

describe('analyzeDash', () => {
  it('lists video and audio representations with resolved quality data', () => {
    const analysis = analyzeDash(
      parseDashManifest(NUMBER_TEMPLATE, 'https://example.com/vod/manifest.mpd'),
    );
    expect(analysis).toMatchObject({
      protocol: 'dash',
      live: false,
      encrypted: false,
      duration: 9.5,
    });
    expect(analysis.video.map((rendition) => rendition.label)).toEqual(['720p', '360p']);
    expect(analysis.video[0]).toMatchObject({ hasMuxedAudio: false, codecs: 'avc1.64001f' });
    expect(analysis.audio[0]).toMatchObject({ language: 'en', bitrate: 128000 });
  });

  it('treats the undetermined language code as unknown', () => {
    const manifest = parseDashManifest(
      NUMBER_TEMPLATE.replace('lang="en"', 'lang="und"'),
      'https://example.com/vod/manifest.mpd',
    );
    const audio = analyzeDash(manifest).audio[0];
    expect(audio?.language).toBeNull();
    expect(audio?.label).toBe('128 kbps');
  });

  it('flags ContentProtection as encrypted and names the DRM system', () => {
    expect(analyzeDash(parseDashManifest(PROTECTED, 'https://example.com/p.mpd'))).toMatchObject({
      encrypted: true,
      encryption: 'Widevine',
    });
  });

  it('flags dynamic manifests as live', () => {
    expect(analyzeDash(parseDashManifest(LIVE, 'https://example.com/l.mpd')).live).toBe(true);
  });

  it('lists single-file subtitle tracks', () => {
    const analysis = analyzeDash(parseDashManifest(SINGLE_FILE, 'https://example.com/s/m.mpd'));
    expect(analysis.subtitles[0]).toMatchObject({ language: 'de' });
  });
});

describe('planDashRepresentation', () => {
  it('expands $Number$ templates with padding over the presentation duration', () => {
    const manifest = parseDashManifest(NUMBER_TEMPLATE, 'https://example.com/vod/manifest.mpd');
    const video = analyzeDash(manifest).video[0];
    if (!video) throw new Error('missing video');
    const plan = planDashRepresentation(manifest, video.uri);
    expect(plan.init?.url).toBe('https://example.com/vod/media/v720/init.mp4');
    expect(plan.segments.map((segment) => segment.url)).toEqual([
      'https://example.com/vod/media/v720/seg-00001.m4s',
      'https://example.com/vod/media/v720/seg-00002.m4s',
      'https://example.com/vod/media/v720/seg-00003.m4s',
    ]);
    expect(plan).toMatchObject({ container: 'fmp4', extension: 'mp4' });
  });

  it('uses representation-level templates and .m4a for audio', () => {
    const manifest = parseDashManifest(NUMBER_TEMPLATE, 'https://example.com/vod/manifest.mpd');
    const audio = analyzeDash(manifest).audio[0];
    if (!audio) throw new Error('missing audio');
    const plan = planDashRepresentation(manifest, audio.uri);
    expect(plan.segments[0]?.url).toBe('https://example.com/vod/media/audio/0.m4s');
    expect(plan.segments).toHaveLength(3);
    expect(plan.extension).toBe('m4a');
  });

  it('expands SegmentTimeline entries with repeats using $Time$', () => {
    const manifest = parseDashManifest(TIMELINE, 'https://example.com/t/manifest.mpd');
    const video = analyzeDash(manifest).video[0];
    if (!video) throw new Error('missing video');
    expect(planDashRepresentation(manifest, video.uri).segments.map((s) => s.url)).toEqual([
      'https://example.com/t/chunk-v1-0.m4s',
      'https://example.com/t/chunk-v1-360000.m4s',
      'https://example.com/t/chunk-v1-720000.m4s',
    ]);
  });

  it('plans a single-file representation as one request', () => {
    const manifest = parseDashManifest(SINGLE_FILE, 'https://example.com/s/m.mpd');
    const video = analyzeDash(manifest).video[0];
    if (!video) throw new Error('missing video');
    const plan = planDashRepresentation(manifest, video.uri);
    expect(plan).toMatchObject({ init: null, extension: 'webm', container: 'webm' });
    expect(plan.segments).toEqual([{ url: 'https://cdn.example.com/full.webm', byteRange: null }]);
  });

  it('takes the parts of a segment list that names only byte ranges from the media file', () => {
    const list = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S">
  <Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1000"><BaseURL>v.mp4</BaseURL>
    <SegmentList timescale="1000" duration="4000">
      <Initialization range="0-862"/><SegmentURL mediaRange="863-7113"/><SegmentURL mediaRange="7114-9000"/>
    </SegmentList>
  </Representation></AdaptationSet></Period>
</MPD>`;
    const plan = planDashRepresentation(parseDashManifest(list, 'https://a.test/m.mpd'), '0/0/v');
    const url = 'https://a.test/v.mp4';
    expect(plan.init).toEqual({ url, byteRange: { offset: 0, length: 863 } });
    expect(plan.segments).toEqual([
      { url, byteRange: { offset: 863, length: 6251 } },
      { url, byteRange: { offset: 7114, length: 1887 } },
    ]);
  });

  it('reads where the presentation starts on the timeline of the media', () => {
    const offsetOf = (xml: string) => {
      const manifest = parseDashManifest(xml, 'https://example.com/s/m.mpd');
      return planDashRepresentation(manifest, analyzeDash(manifest).video[0]?.uri ?? '').timeOffset;
    };
    expect(offsetOf(NUMBER_TEMPLATE)).toBe(0);
    expect(
      offsetOf(
        NUMBER_TEMPLATE.replace('startNumber="1"', 'startNumber="1" presentationTimeOffset="83"'),
      ),
    ).toBe(0.083);
    expect(offsetOf(SINGLE_FILE)).toBe(0);
    expect(
      offsetOf(
        SINGLE_FILE.replace(
          'indexRange',
          'timescale="48000" presentationTimeOffset="1200" indexRange',
        ),
      ),
    ).toBe(0.025);
  });

  it('refuses protected representations', () => {
    const manifest = parseDashManifest(PROTECTED, 'https://example.com/p.mpd');
    expect(() => planDashRepresentation(manifest, '0/0/v')).toThrow(StreamError);
  });

  it('rejects documents that are not MPDs', () => {
    expect(() => parseDashManifest('<html><body/></html>', 'https://example.com/x.mpd')).toThrow(
      StreamError,
    );
  });
});
