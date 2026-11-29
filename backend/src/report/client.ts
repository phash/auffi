import type { ReportPreview } from './payload.js';

export interface ReportClientConfig {
  baseUrl: string;
  fallbackUrl: string;
  key: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export type SendResult = { ok: true; ref: string } | { ok: false; status: number | null; detail?: string };

export interface ReportAttachment {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

const DEFAULT_BASE = 'https://report.mr-development.de';
export const REPORT_FALLBACK_URL = 'https://praxiszeit.mr-development.de';
const ALLOWED_HOSTS = new Set(['report.mr-development.de', 'praxiszeit.mr-development.de']);
const DNS_TLS_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);
const MAX_CAUSE_DEPTH = 3;

export function parseReportBaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw === '') return DEFAULT_BASE;
  const invalid = new Error('REPORT_BASE_URL must be https://report.mr-development.de or https://praxiszeit.mr-development.de');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw invalid;
  }
  const bareRaw = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (
    u.protocol !== 'https:' ||
    !ALLOWED_HOSTS.has(u.hostname) ||
    u.username !== '' ||
    u.password !== '' ||
    u.port !== '' ||
    u.search !== '' ||
    u.hash !== '' ||
    u.pathname !== '/' ||
    bareRaw !== `https://${u.hostname}`
  ) {
    throw invalid;
  }
  return `https://${u.hostname}`;
}

function isDnsOrTlsCode(code: string): boolean {
  return DNS_TLS_CODES.has(code) || code.startsWith('CERT_') || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_');
}

// undici wraps the socket/DNS error in `cause`; happy-eyeballs failures arrive as an AggregateError.
function isDnsOrTlsError(err: unknown, depth = 0): boolean {
  if (typeof err !== 'object' || err === null || depth > MAX_CAUSE_DEPTH) return false;
  const { code, cause, errors } = err as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof code === 'string' && isDnsOrTlsCode(code)) return true;
  if (isDnsOrTlsError(cause, depth + 1)) return true;
  return err instanceof AggregateError && Array.isArray(errors) && errors.some((e) => isDnsOrTlsError(e, depth + 1));
}

function buildForm(p: ReportPreview, key: string, attachment?: ReportAttachment): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(p.fields)) {
    if (v !== undefined) form.append(k, v);
  }
  form.append('title', p.title);
  form.append('description', p.description);
  form.append('credential', key);
  if (attachment) {
    form.append('attachment', new Blob([attachment.bytes], { type: attachment.mime }), attachment.name);
  }
  return form;
}

async function readResult(res: Response): Promise<SendResult> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const obj = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  if (res.status === 201 && typeof obj.ref === 'string') return { ok: true, ref: obj.ref };
  return { ok: false, status: res.status, detail: typeof obj.detail === 'string' ? obj.detail : undefined };
}

export function createReportClient(cfg: ReportClientConfig) {
  const doFetch = cfg.fetchImpl ?? fetch;

  async function post(base: string, p: ReportPreview, signal: AbortSignal, attachment?: ReportAttachment): Promise<SendResult> {
    const res = await doFetch(`${base}/v1/reports`, {
      method: 'POST',
      headers: { 'User-Agent': 'Auffi-Backend' },
      body: buildForm(p, cfg.key, attachment),
      signal,
      redirect: 'error',
    });
    return readResult(res);
  }

  return {
    async send(p: ReportPreview, attachment?: ReportAttachment): Promise<SendResult> {
      const signal = AbortSignal.timeout(cfg.timeoutMs);
      try {
        return await post(cfg.baseUrl, p, signal, attachment);
      } catch (err) {
        if (!isDnsOrTlsError(err) || signal.aborted) return { ok: false, status: null };
      }
      try {
        return await post(cfg.fallbackUrl, p, signal, attachment);
      } catch {
        return { ok: false, status: null };
      }
    },
  };
}

export type ReportClient = ReturnType<typeof createReportClient>;
