import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createReportClient, parseReportBaseUrl } from '../src/report/client.js';
import type { ReportPreview } from '../src/report/payload.js';

const KEY = 'mrk_auffi_supersecretvalue';

interface Seen {
  fields: Record<string, string>;
  file?: { name: string; type: string; size: number };
  headers: Record<string, string | string[] | undefined>;
}

let server: Server;
let base: string;
let seen: Seen[] = [];
let other: Server;
let otherBase: string;
let otherHits = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const form = await new Response(Buffer.concat(chunks), {
        headers: { 'content-type': String(req.headers['content-type']) },
      }).formData();
      const entry: Seen = { fields: {}, headers: req.headers };
      for (const [k, v] of form.entries()) {
        if (typeof v === 'string') entry.fields[k] = v;
        else entry.file = { name: v.name, type: v.type, size: v.size };
      }
      seen.push(entry);
      const m = /__status=(\d{3}|slow)/.exec(entry.fields.title ?? '');
      if (m?.[1] === 'slow') return; // hang like protocol §12
      if (entry.fields.title === '__status=stall') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"ref":');
        return;
      }
      if (entry.fields.title === '__status=redirect') {
        res.writeHead(307, { location: `${otherBase}/v1/reports` });
        res.end();
        return;
      }
      const code = m ? Number(m[1]) : 201;
      if (code === 201) {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', ref: 'auffi-7', status: 'received' }));
      } else if (code === 500) {
        res.writeHead(500);
        res.end('<html>boom</html>');
      } else if (code === 413) {
        res.writeHead(413);
        res.end();
      } else if (code === 503) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ detail: 42 }));
      } else {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ detail: `fehler ${code}` }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  other = createServer((_req, res) => {
    otherHits++;
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"ref":"leaked"}');
  });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  other.close();
});

afterEach(() => {
  seen = [];
  otherHits = 0;
});

function preview(title = 'Titel'): ReportPreview {
  return {
    title,
    description: 'Beschreibung',
    fields: {
      protocol: 'mrd-report-1',
      product: 'auffi',
      kind: 'bug',
      component: 'viewer',
      app_version: 'web-abc',
      os: 'Firefox 130',
      channel: 'stable',
      install_id: '11111111-2222-4333-8444-555555555555',
    },
    credential: 'mrk_auffi_… (nicht angezeigt)',
  };
}

const cfg = () => ({ baseUrl: base, fallbackUrl: base, key: KEY, timeoutMs: 2000 });

describe('report client', () => {
  it('201 returns ref', async () => {
    const r = await createReportClient(cfg()).send(preview());
    expect(r).toEqual({ ok: true, ref: 'auffi-7' });
    expect(seen[0]?.headers['user-agent']).toBe('Auffi-Backend');
  });

  it('sends every field and the real credential, never the display hint', async () => {
    const p = preview();
    p.fields.contact_email = 'a@b.de';
    await createReportClient(cfg()).send(p, { name: 'shot.png', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) });
    const s = seen[0]!;
    expect(s.fields).toEqual({
      ...p.fields,
      title: 'Titel',
      description: 'Beschreibung',
      credential: KEY,
    });
    expect(s.file).toEqual({ name: 'shot.png', type: 'image/png', size: 3 });
  });

  it('omits contact_email and attachment when absent', async () => {
    await createReportClient(cfg()).send(preview());
    expect('contact_email' in seen[0]!.fields).toBe(false);
    expect(seen[0]!.file).toBeUndefined();
  });

  it.each([403, 422])('maps %i with detail', async (code) => {
    const r = await createReportClient(cfg()).send(preview(`__status=${code}`));
    expect(r).toEqual({ ok: false, status: code, detail: `fehler ${code}` });
  });

  it('maps bodyless 413, non-JSON 500 and non-string detail without detail', async () => {
    const c = createReportClient(cfg());
    expect(await c.send(preview('__status=413'))).toEqual({ ok: false, status: 413, detail: undefined });
    expect(await c.send(preview('__status=500'))).toEqual({ ok: false, status: 500, detail: undefined });
    expect(await c.send(preview('__status=503'))).toEqual({ ok: false, status: 503, detail: undefined });
  });

  it('maps upstream 429 without retry', async () => {
    const r = await createReportClient(cfg()).send(preview('__status=429'));
    expect(r).toMatchObject({ ok: false, status: 429 });
    expect(seen).toHaveLength(1);
  });

  it('times out with status null and makes exactly one call', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      calls++;
      return fetch(input, init);
    };
    const t0 = Date.now();
    const r = await createReportClient({ ...cfg(), timeoutMs: 200, fetchImpl }).send(preview('__status=slow'));
    expect(r).toEqual({ ok: false, status: null });
    expect(Date.now() - t0).toBeLessThan(200 + 1500);
    expect(calls).toBe(1);
  });

  it('shares one deadline across a DNS failure and a hanging fallback', async () => {
    const fetchImpl: typeof fetch = (input, init) => {
      if (String(input).startsWith('https://nonexistent.invalid')) {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      }
      return fetch(input, init);
    };
    const t0 = Date.now();
    const r = await createReportClient({ ...cfg(), baseUrl: 'https://nonexistent.invalid', timeoutMs: 400, fetchImpl }).send(
      preview('__status=slow'),
    );
    expect(r).toEqual({ ok: false, status: null });
    expect(Date.now() - t0).toBeLessThan(400 + 1500);
  });

  it('times out when the body stalls after the headers', async () => {
    const t0 = Date.now();
    const r = await createReportClient({ ...cfg(), timeoutMs: 300 }).send(preview('__status=stall'));
    expect(r).toEqual({ ok: false, status: null });
    expect(Date.now() - t0).toBeLessThan(300 + 1500);
  });

  it('does not follow redirects and never contacts the redirect target', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      calls++;
      return fetch(input, init);
    };
    const r = await createReportClient({ ...cfg(), fetchImpl }).send(preview('__status=redirect'));
    expect(r).toEqual({ ok: false, status: null });
    expect(otherHits).toBe(0);
    expect(calls).toBe(1);
  });

  it('does not fall back on 5xx', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      urls.push(String(input));
      return fetch(input, init);
    };
    await createReportClient({ ...cfg(), fetchImpl }).send(preview('__status=500'));
    expect(urls).toHaveLength(1);
  });

  it('falls back exactly once on a DNS error', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      urls.push(String(input));
      if (String(input).startsWith('https://nonexistent.invalid')) {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      }
      return fetch(input, init);
    };
    const r = await createReportClient({ ...cfg(), baseUrl: 'https://nonexistent.invalid', fetchImpl }).send(preview());
    expect(r).toEqual({ ok: true, ref: 'auffi-7' });
    expect(urls).toEqual(['https://nonexistent.invalid/v1/reports', `${base}/v1/reports`]);
  });

  it('does not fall back twice when the fallback also fails DNS', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = () => {
      calls++;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } });
    };
    const r = await createReportClient({ ...cfg(), fetchImpl }).send(preview());
    expect(r).toEqual({ ok: false, status: null });
    expect(calls).toBe(2);
  });

  it('does not fall back on other network errors', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = () => {
      calls++;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    };
    const r = await createReportClient({ ...cfg(), fetchImpl }).send(preview());
    expect(r).toEqual({ ok: false, status: null });
    expect(calls).toBe(1);
  });

  it('never leaks the key into results', async () => {
    const fetchImpl: typeof fetch = () => {
      throw Object.assign(new TypeError(`boom ${KEY}`), { cause: new Error(`inner ${KEY}`) });
    };
    const r = await createReportClient({ ...cfg(), fetchImpl }).send(preview());
    expect(r).toEqual({ ok: false, status: null });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it('puts the key only into credential and ignores preview.credential', async () => {
    const p = { ...preview(), credential: 'HINT-xyz' } as unknown as ReportPreview;
    await createReportClient(cfg()).send(p);
    const { credential, ...rest } = seen[0]!.fields;
    expect(credential).toBe(KEY);
    for (const v of Object.values(rest)) {
      expect(v).not.toContain(KEY);
      expect(v).not.toContain('HINT-xyz');
    }
  });

  describe('fallback classification', () => {
    const failing = (err: unknown, urls: string[]): typeof fetch => (input) => {
      urls.push(String(input));
      return Promise.reject(err);
    };
    const wrap = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

    it.each([
      'ENOTFOUND',
      'EAI_AGAIN',
      'EAI_FAIL',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'ERR_SSL_WRONG_VERSION_NUMBER',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_GET_ISSUER_CERT',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
    ])('falls back once on %s', async (code) => {
      const urls: string[] = [];
      await createReportClient({ ...cfg(), baseUrl: 'https://a.invalid', fetchImpl: failing(wrap(code), urls) }).send(preview());
      expect(urls).toHaveLength(2);
    });

    it('finds the code three levels deep and inside AggregateError', async () => {
      const deep = Object.assign(new TypeError('x'), { cause: { cause: { cause: { code: 'ENOTFOUND' } } } });
      const agg = Object.assign(new TypeError('x'), { cause: new AggregateError([new Error('a'), { code: 'EAI_AGAIN' }]) });
      for (const err of [deep, agg]) {
        const urls: string[] = [];
        await createReportClient({ ...cfg(), fetchImpl: failing(err, urls) }).send(preview());
        expect(urls).toHaveLength(2);
      }
    });

    it.each([
      ['AbortError', new DOMException('aborted', 'AbortError')],
      ['TimeoutError', new DOMException('timeout', 'TimeoutError')],
      ['ECONNREFUSED', wrap('ECONNREFUSED')],
      ['UND_ERR_SOCKET', wrap('UND_ERR_SOCKET')],
      ['non-Error rejection', 'boom'],
      ['cyclic cause', (() => { const e: Error = new Error('c'); e.cause = e; return e; })()],
    ])('does not fall back on %s', async (_n, err) => {
      const urls: string[] = [];
      const r = await createReportClient({ ...cfg(), fetchImpl: failing(err, urls) }).send(preview());
      expect(r).toEqual({ ok: false, status: null });
      expect(urls).toHaveLength(1);
    });
  });
});

describe('parseReportBaseUrl', () => {
  it('defaults when unset or empty', () => {
    expect(parseReportBaseUrl(undefined)).toBe('https://report.mr-development.de');
    expect(parseReportBaseUrl('')).toBe('https://report.mr-development.de');
  });

  it('accepts both allowed hosts and strips one trailing slash', () => {
    expect(parseReportBaseUrl('https://praxiszeit.mr-development.de')).toBe('https://praxiszeit.mr-development.de');
    expect(parseReportBaseUrl('https://report.mr-development.de/')).toBe('https://report.mr-development.de');
  });

  it.each([
    'http://report.mr-development.de',
    'https://evil.example',
    'https://report.mr-development.de/v1',
    'https://report.mr-development.de//',
    'https://report.mr-development.de:8443',
    'https://user@report.mr-development.de',
    'https://report.mr-development.de?x=1',
    'https://report.mr-development.de/#f',
    'https://report.mr-development.de.evil.example',
    'not a url',
  ])('rejects %s naming only the env var', (raw) => {
    let msg = '';
    try {
      parseReportBaseUrl(raw);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('REPORT_BASE_URL');
    expect(msg).not.toContain('evil');
    expect(msg).not.toContain('user@');
  });
});
