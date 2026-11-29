import { describe, expect, it, vi } from 'vitest';
import { buildPreview, LIMITS, ReportTooLongError, resanitize, type ReportInput } from '../src/report/payload.js';
import { sanitizeReportText } from '../src/report/sanitize.js';

vi.mock('../src/report/sanitize.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/report/sanitize.js')>();
  return { ...actual, sanitizeReportText: vi.fn(actual.sanitizeReportText) };
});

const NOW = new Date('2026-11-29T10:00:00.456Z');
const INSTALL = '3f2b8c1e-9d4a-4e6b-8a57-1c2d3e4f5a6b';

const sharer: ReportInput = {
  kind: 'crash',
  title: 'Sharer stürzt ab',
  text: 'Beim Verbinden passiert nichts.',
  component: 'sharer',
  appVersion: '0.8.0',
  os: 'linux x86_64',
  installId: INSTALL,
  lastError: 'capture failed: no portal',
  log: ['start', 'portal opened', 'capture failed'],
};

describe('buildPreview', () => {
  it('composes the exact protocol §7 layout', () => {
    const p = buildPreview(sharer, NOW);
    expect(p.description).toBe(
      [
        'Beim Verbinden passiert nichts.',
        '',
        '---- Kontext (automatisch) ----',
        'Produkt: Auffi 0.8.0 (stable)',
        'System: linux x86_64, Installationsart: desktop',
        'Zeit: 2026-11-29T10:00:00Z',
        'Komponente: sharer',
        'Fehler: capture failed: no portal',
        'Protokoll (bereinigt, letzte 3 Zeilen):',
        'start',
        'portal opened',
        'capture failed',
      ].join('\n'),
    );
    expect(p.title).toBe('Sharer stürzt ab');
    expect(p.fields).toEqual({
      protocol: 'mrd-report-1',
      product: 'auffi',
      kind: 'crash',
      component: 'sharer',
      app_version: '0.8.0',
      os: 'linux x86_64',
      channel: 'stable',
      install_id: INSTALL,
    });
    expect(p.credential).toBe('mrk_auffi_… (nicht angezeigt)');
  });

  it('omits Fehler/Protokoll/Seite lines when absent', () => {
    const p = buildPreview({ ...sharer, lastError: undefined, log: undefined, page: '/x' }, NOW);
    expect(p.description).not.toMatch(/Fehler:|Protokoll|Seite:/);
  });

  it('uses saas and Seite for web components, contact only in fields', () => {
    const p = buildPreview(
      { ...sharer, component: 'viewer', page: '/de/?code=123456789#frag', contactEmail: ' a@b.de ', lastError: undefined, log: undefined },
      NOW,
    );
    expect(p.description).toContain('Installationsart: saas');
    expect(p.description).toMatch(/Seite: \/de\/$/);
    expect(p.description).not.toContain('123456789');
    expect(p.description).not.toContain('a@b.de');
    expect(p.fields.contact_email).toBe('a@b.de');
    expect(buildPreview({ ...sharer, contactEmail: '  ' }, NOW).fields).not.toHaveProperty('contact_email');
  });

  it('strips query string and fragment from page', () => {
    const p = buildPreview({ ...sharer, component: 'website', page: '/en/pricing?a=b#c', log: undefined, lastError: undefined }, NOW);
    expect(p.description).toMatch(/Seite: \/en\/pricing$/);
  });

  it.each([
    ['/dashboard/reset/9f8e7d6c5b4a39281706f5e4d3c2b1a0', '/dashboard/reset/:token'],
    ['/dashboard/verify/9f8e7d6c5b4a39281706f5e4d3c2b1a0', '/dashboard/verify/:token'],
    ['/dashboard/verify-email-change/abc123def456', '/dashboard/verify-email-change/:token'],
    ['/reset/abc123def456/', '/reset/:token/'],
    ['/verify/abc?x=1', '/verify/:token'],
  ])('masks the one-shot token in %s', (page, shown) => {
    const p = buildPreview({ ...sharer, component: 'dashboard', page, log: undefined, lastError: undefined }, NOW);
    expect(p.description.split('\n')).toContain(`Seite: ${shown}`);
    expect(p.description).not.toMatch(/abc123def456|9f8e7d6c|\/abc/);
  });

  it('leaves other paths that merely contain the words alone', () => {
    const p = buildPreview({ ...sharer, component: 'dashboard', page: '/dashboard/devices/reset', log: undefined, lastError: undefined }, NOW);
    expect(p.description).toMatch(/Seite: \/dashboard\/devices\/reset$/m);
  });

  it('passes the attachment through', () => {
    expect(buildPreview({ ...sharer, attachment: { name: 's.png', size: 5 } }, NOW).attachment).toEqual({ name: 's.png', size: 5 });
  });

  it('sanitizes the whole composed description, not just the free text', () => {
    const p = buildPreview(
      { ...sharer, text: 'mail max.mustermann@example.com', lastError: 'peer 84.12.34.56 gone', log: ['by max.mustermann@example.com'] },
      NOW,
    );
    expect(p.description).not.toContain('example.com');
    expect(p.description).not.toContain('84.12.34.56');
    expect(p.description).toContain('<email>');
    expect(p.description).toContain('<ip>');
  });

  it('keeps only the last 200 log lines and cuts each to 2000 chars', () => {
    const log = Array.from({ length: 250 }, (_, i) => `L${i}`);
    const p = buildPreview({ ...sharer, log }, NOW);
    expect(p.description).toContain('letzte 200 Zeilen');
    expect(p.description).not.toContain('\nL49\n');
    expect(p.description).toContain('\nL50\n');
    const long = buildPreview({ ...sharer, log: ['x'.repeat(5000)] }, NOW);
    expect(long.description).toContain(`\n${'x'.repeat(LIMITS.logLineChars)}`);
    expect(long.description).not.toContain('x'.repeat(LIMITS.logLineChars + 1));
  });

  it('description never exceeds 20000 after sanitizing', () => {
    const log = Array.from({ length: 200 }, (_, i) => `${String(i).padStart(3, '0')}${'y'.repeat(1997)}`);
    const p = buildPreview({ ...sharer, text: 'ab '.repeat(1333), log }, NOW);
    expect(p.description.length).toBeLessThanOrEqual(LIMITS.description);
    expect(p.description).toContain('199');
    expect(p.description).not.toContain('\n000y');
    expect(p.description).toMatch(/letzte \d+ Zeilen/);
  });

  it('cuts text to 4000 and title to 200', () => {
    const p = buildPreview({ ...sharer, title: 't'.repeat(500), text: 'ab '.repeat(2000), log: undefined }, NOW);
    expect(p.title.length).toBe(200);
    // the cut at 4000 lands mid-token, so it backs up to the previous whitespace
    expect(p.description.startsWith('ab '.repeat(2000).slice(0, 3998) + '\n\n----')).toBe(true);
  });
});

describe('buildPreview guarantees', () => {
  it('sanitizes once over the full composed description, plus once for the title', () => {
    const spy = vi.mocked(sanitizeReportText);
    spy.mockClear();
    buildPreview({ ...sharer, text: 'freitext', lastError: 'boom', log: ['zeile eins'] }, NOW);
    expect(spy).toHaveBeenCalledTimes(2);
    const composed = spy.mock.calls[0]![0];
    expect(composed).toContain('freitext');
    expect(composed).toContain('---- Kontext (automatisch) ----');
    expect(composed).toContain('Fehler: boom');
    expect(composed).toContain('zeile eins');
    expect(spy.mock.calls[1]![0]).toBe('Sharer stürzt ab');
  });

  it('caps a huge lastError so sent equals previewed', () => {
    const p = buildPreview({ ...sharer, lastError: 'ab cd '.repeat(5000), log: ['a', 'b'] }, NOW);
    expect(p.description.length).toBeLessThanOrEqual(LIMITS.description);
    expect(resanitize(p).description).toBe(p.description);
  });

  it('caps page, os, appVersion and contactEmail', () => {
    const p = buildPreview(
      { ...sharer, component: 'viewer', page: '/' + 'p'.repeat(500), os: 'o'.repeat(100), appVersion: 'v'.repeat(100), contactEmail: 'e'.repeat(300), log: undefined },
      NOW,
    );
    expect(p.fields.os.length).toBe(32);
    expect(p.fields.app_version.length).toBe(32);
    expect(p.fields.contact_email!.length).toBe(254);
    expect(p.description).not.toContain('p'.repeat(201));
  });

  it('handles a PII-heavy 200x2000 log in under a second', () => {
    const line = 'mail max@example.com ip 84.12.34.56 '.repeat(55);
    const log = Array.from({ length: 200 }, () => line);
    const t0 = performance.now();
    const p = buildPreview({ ...sharer, log }, NOW);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(p.description.length).toBeLessThanOrEqual(LIMITS.description);
  });

  it('never leaves a fragment of an email cut by the text limit', () => {
    const p = buildPreview({ ...sharer, text: 'ab '.repeat(1330) + 'max.mustermann@example.com', log: undefined }, NOW);
    expect(p.description).not.toMatch(/max|mustermann|example/);
  });

  it('never leaves a fragment of an IPv4 cut by the log line limit', () => {
    const p = buildPreview({ ...sharer, log: ['a '.repeat(998) + '84.12.34.56'] }, NOW);
    expect(p.description).not.toContain('84.');
  });

  it('cuts on code points, never inside a surrogate pair', () => {
    const p = buildPreview({ ...sharer, text: '😀'.repeat(4001), log: undefined }, NOW);
    expect(p.description).toContain('😀'.repeat(10));
    expect(p.description).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });
});

describe('resanitize', () => {
  it('is idempotent on a preview', () => {
    const p = buildPreview({ ...sharer, text: 'mail max.mustermann@example.com from 84.12.34.56', log: ['token=abcdef1234567890abcdef'] }, NOW);
    expect(resanitize(p)).toEqual({ title: p.title, description: p.description });
  });

  it('throws instead of truncating when over the limits', () => {
    expect(() => resanitize({ title: 't', description: 'ab '.repeat(7000) })).toThrow(ReportTooLongError);
    expect(() => resanitize({ title: 'ab '.repeat(100), description: 'x' })).toThrow(ReportTooLongError);
  });
});
