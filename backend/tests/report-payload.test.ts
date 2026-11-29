import { describe, expect, it } from 'vitest';
import { buildPreview, LIMITS, resanitize, type ReportInput } from '../src/report/payload.js';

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
    expect(p.description.startsWith('ab '.repeat(2000).slice(0, 4000) + '\n\n----')).toBe(true);
  });
});

describe('resanitize', () => {
  it('is idempotent on a preview', () => {
    const p = buildPreview({ ...sharer, text: 'mail max.mustermann@example.com from 84.12.34.56', log: ['token=abcdef1234567890abcdef'] }, NOW);
    expect(resanitize(p)).toEqual({ title: p.title, description: p.description });
  });
});
