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

function pagePath(page: string): string {
  const end = page.search(/[?#]/);
  return end === -1 ? page : page.slice(0, end);
}

function compose(input: ReportInput, now: Date, log: string[]): string {
  const lines = [
    input.text.slice(0, LIMITS.text),
    '',
    '---- Kontext (automatisch) ----',
    `Produkt: Auffi ${input.appVersion} (stable)`,
    `System: ${input.os}, Installationsart: ${input.component === 'sharer' ? 'desktop' : 'saas'}`,
    `Zeit: ${now.toISOString().replace(/\.\d{3}Z$/, 'Z')}`,
    `Komponente: ${input.component}`,
  ];
  if (input.page && input.component !== 'sharer') lines.push(`Seite: ${pagePath(input.page)}`);
  if (input.lastError) lines.push(`Fehler: ${input.lastError}`);
  if (log.length > 0) lines.push(`Protokoll (bereinigt, letzte ${log.length} Zeilen):`, ...log);
  return lines.join('\n');
}

export function buildPreview(input: ReportInput, now: Date): ReportPreview {
  let log = (input.log ?? []).slice(-LIMITS.logLines).map((l) => l.slice(0, LIMITS.logLineChars));
  let description = sanitizeReportText(compose(input, now, log));
  while (description.length > LIMITS.description && log.length > 0) {
    log = log.slice(1);
    description = sanitizeReportText(compose(input, now, log));
  }

  const contactEmail = input.contactEmail?.trim();
  const preview: ReportPreview = {
    title: sanitizeReportText(input.title).slice(0, LIMITS.title),
    description,
    fields: {
      protocol: 'mrd-report-1',
      product: 'auffi',
      kind: input.kind,
      component: input.component,
      app_version: input.appVersion,
      os: input.os,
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
  return {
    title: sanitizeReportText(p.title).slice(0, LIMITS.title),
    description: sanitizeReportText(p.description).slice(0, LIMITS.description),
  };
}
