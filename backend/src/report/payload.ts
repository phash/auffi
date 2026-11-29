import { sanitizeReportText } from './sanitize.js';

export type ReportComponent = 'viewer' | 'website' | 'dashboard' | 'sharer';
export type ReportKind = 'bug' | 'feedback' | 'crash';

export interface ReportInput {
  kind: ReportKind;
  title: string;
  text: string;
  component: ReportComponent;
  appVersion: string;
  os: string;
  installId: string;
  contactEmail?: string;
  page?: string;
  lastError?: string;
  log?: string[];
  attachment?: { name: string; size: number };
}

export interface ReportPreview {
  title: string;
  description: string;
  fields: {
    protocol: 'mrd-report-1';
    product: 'auffi';
    kind: ReportKind;
    component: ReportComponent;
    app_version: string;
    os: string;
    channel: 'stable';
    install_id: string;
    contact_email?: string;
  };
  attachment?: { name: string; size: number };
  credential: 'mrk_auffi_… (nicht angezeigt)';
}

export const LIMITS = { title: 200, description: 20000, text: 4000, logLines: 200, logLineChars: 2000 } as const;

const FIELD_LIMITS = { lastError: 2000, page: 200, os: 32, appVersion: 32, contactEmail: 254 } as const;
const BOUNDARY_WINDOW = 200;

export class ReportTooLongError extends Error {
  constructor() {
    super('report exceeds the protocol limits');
    this.name = 'ReportTooLongError';
  }
}

// Cutting inside a token would leave a fragment (e.g. half an email) that no sanitizer rule matches,
// so the cut backs up to whitespace; code points keep surrogate pairs whole.
function cut(s: string, limit: number): string {
  const cps = Array.from(s);
  if (cps.length <= limit) return s;
  const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/u.test(c);
  if (isSpace(cps[limit])) return cps.slice(0, limit).join('');
  for (let i = limit - 1; i >= Math.max(0, limit - BOUNDARY_WINDOW); i--) {
    if (isSpace(cps[i])) return cps.slice(0, i).join('');
  }
  return cps.slice(0, limit).join('');
}

// The dashboard's one-shot links carry their token in the path; masked here so a crafted client is covered too.
const TOKEN_SEGMENT = /(^|\/)(reset|verify|verify-email-change)\/[^/]+/g;

function pagePath(page: string): string {
  const end = page.search(/[?#]/);
  const path = (end === -1 ? page : page.slice(0, end)).replace(TOKEN_SEGMENT, '$1$2/:token');
  return cut(path, FIELD_LIMITS.page);
}

function compose(input: ReportInput, now: Date, log: string[]): string {
  const lines = [
    cut(input.text, LIMITS.text),
    '',
    '---- Kontext (automatisch) ----',
    `Produkt: Auffi ${cut(input.appVersion, FIELD_LIMITS.appVersion)} (stable)`,
    `System: ${cut(input.os, FIELD_LIMITS.os)}, Installationsart: ${input.component === 'sharer' ? 'desktop' : 'saas'}`,
    `Zeit: ${now.toISOString().replace(/\.\d{3}Z$/, 'Z')}`,
    `Komponente: ${input.component}`,
  ];
  if (input.page && input.component !== 'sharer') lines.push(`Seite: ${pagePath(input.page)}`);
  if (input.lastError) lines.push(`Fehler: ${cut(input.lastError, FIELD_LIMITS.lastError)}`);
  if (log.length > 0) lines.push(`Protokoll (bereinigt, letzte ${log.length} Zeilen):`, ...log);
  return lines.join('\n');
}

// Sanitized length is not strictly monotonic in the kept line count, so the binary-search result is verified
// and walked down until it fits.
function fitDescription(input: ReportInput, now: Date, allLog: string[]): string {
  const render = (keep: number): string => sanitizeReportText(compose(input, now, keep === 0 ? [] : allLog.slice(-keep)));
  const full = render(allLog.length);
  if (full.length <= LIMITS.description) return full;

  let lo = 0;
  let hi = allLog.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (render(mid).length <= LIMITS.description) lo = mid;
    else hi = mid - 1;
  }
  for (let keep = lo; keep >= 0; keep--) {
    const out = render(keep);
    if (out.length <= LIMITS.description) return out;
  }
  throw new ReportTooLongError();
}

export function buildPreview(input: ReportInput, now: Date): ReportPreview {
  const log = (input.log ?? []).slice(-LIMITS.logLines).map((l) => cut(l, LIMITS.logLineChars));
  const description = fitDescription(input, now, log);

  const contactEmail = cut(input.contactEmail?.trim() ?? '', FIELD_LIMITS.contactEmail);
  const preview: ReportPreview = {
    title: cut(sanitizeReportText(input.title), LIMITS.title),
    description,
    fields: {
      protocol: 'mrd-report-1',
      product: 'auffi',
      kind: input.kind,
      component: input.component,
      app_version: cut(input.appVersion, FIELD_LIMITS.appVersion),
      os: cut(input.os, FIELD_LIMITS.os),
      channel: 'stable',
      install_id: input.installId,
      ...(contactEmail ? { contact_email: contactEmail } : {}),
    },
    credential: 'mrk_auffi_… (nicht angezeigt)',
  };
  if (input.attachment) preview.attachment = input.attachment;
  return preview;
}

export function resanitize(p: Pick<ReportPreview, 'title' | 'description'>): { title: string; description: string } {
  const title = sanitizeReportText(p.title);
  const description = sanitizeReportText(p.description);
  if (Array.from(title).length > LIMITS.title || description.length > LIMITS.description) throw new ReportTooLongError();
  return { title, description };
}
