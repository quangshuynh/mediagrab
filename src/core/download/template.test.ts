import { describe, expect, it } from 'vitest';
import { renderTemplate, validateTemplate, type TemplateContext } from './template';

const context: TemplateContext = {
  title: 'Big Buck Bunny',
  name: 'bbb_sunflower',
  extension: 'mp4',
  domain: 'example.com',
  mediaDomain: 'cdn.example.com',
  category: 'video',
  width: 1920,
  height: 1080,
  quality: '1080p',
  duration: 205,
  date: new Date(2026, 10, 30, 9, 5, 7),
  project: 'Launch Trailer',
  pageTitle: 'Watch Big Buck Bunny',
};

describe('renderTemplate', () => {
  it('renders the documented example template', () => {
    expect(renderTemplate('{project}/{domain}/{title}_{resolution}.{extension}', context)).toBe(
      'Launch Trailer/example.com/Big Buck Bunny_1920x1080.mp4',
    );
  });

  it('removes empty directories and dangling separators for missing values', () => {
    expect(
      renderTemplate('{project}/{domain}/{title}_{resolution}.{extension}', {
        ...context,
        project: null,
        width: null,
        height: null,
      }),
    ).toBe('example.com/Big Buck Bunny.mp4');
  });

  it('appends the extension when the template omits it', () => {
    expect(renderTemplate('{name}', context)).toBe('bbb_sunflower.mp4');
  });

  it('formats date, time and duration tokens', () => {
    expect(renderTemplate('{date}_{time}_{duration}', context)).toBe(
      '2026-11-30_09-05-07_3m25s.mp4',
    );
  });

  it('cannot create directories or traverse upwards through values', () => {
    expect(renderTemplate('{title}', { ...context, title: '../../evil/name' })).toBe(
      'evil_name.mp4',
    );
  });

  it('falls back to the original name when the title is unknown', () => {
    expect(renderTemplate('{title}', { ...context, title: null })).toBe('bbb_sunflower.mp4');
  });

  it('drops unknown tokens', () => {
    expect(renderTemplate('{title}{nope}', context)).toBe('Big Buck Bunny.mp4');
  });

  it('uses a height-only resolution when the width is unknown', () => {
    expect(renderTemplate('{resolution}', { ...context, width: null })).toBe('1080p.mp4');
  });
});

describe('validateTemplate', () => {
  it('accepts known tokens', () => {
    expect(validateTemplate('{project}/{domain}/{title}.{ext}')).toEqual({
      valid: true,
      unknownTokens: [],
    });
  });

  it('reports unknown tokens', () => {
    expect(validateTemplate('{title}-{author}')).toEqual({
      valid: false,
      unknownTokens: ['author'],
    });
  });

  it('rejects empty templates', () => {
    expect(validateTemplate('   ').valid).toBe(false);
  });
});
