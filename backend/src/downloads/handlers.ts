import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "../db.js";

/**
 * Public download counters surfaced on /download/.
 *
 * `KNOWN_ASSETS` is the allow-list — the file proxy 404s for anything
 * else so we can't be flooded with arbitrary asset_name rows. When a new
 * release ships:
 *   1) upload the new artefacts to the GitHub release
 *   2) bump this list to match the asset filenames
 *   3) bump viewer/public/download/index.html to point at them
 * Counts persist across releases — old assets keep their tallies, the
 * GET endpoint returns whatever rows exist for the listed names.
 */
export const KNOWN_ASSETS: ReadonlySet<string> = new Set([
  // 0.8.4 — released 2026-12-22. Plainer look of the sharer window; no
  // change to connection or protocol.
  "Auffi_0.8.4_amd64.deb",
  "Auffi-0.8.4-1.x86_64.rpm",
  "Auffi_0.8.4_amd64.AppImage",
  "Auffi_0.8.4_x64-setup.exe",
  "Auffi_0.8.4_x64_en-US.msi",
  "Auffi_0.8.4_x64_portable.exe",
  // 0.8.3 — released 2026-12-20. rustls on the aws-lc-rs provider
  // (post-quantum key exchange) and Dependabot patch updates.
  "Auffi_0.8.3_amd64.deb",
  "Auffi-0.8.3-1.x86_64.rpm",
  "Auffi_0.8.3_amd64.AppImage",
  "Auffi_0.8.3_x64-setup.exe",
  "Auffi_0.8.3_x64_en-US.msi",
  "Auffi_0.8.3_x64_portable.exe",
  // 0.8.2 — released 2026-12-12. Supersedes 0.8.1, whose report dialog never
  // got the Tauri transport (load order) and could not send; 0.8.1 was
  // withdrawn the same day and is deliberately not listed.
  "Auffi_0.8.2_amd64.deb",
  "Auffi-0.8.2-1.x86_64.rpm",
  "Auffi_0.8.2_amd64.AppImage",
  "Auffi_0.8.2_x64-setup.exe",
  "Auffi_0.8.2_x64_en-US.msi",
  "Auffi_0.8.2_x64_portable.exe",
  // 0.8.0 — released 2026-11-20. Dark Engineering redesign of the sharer
  // window and Icon A; first release built on the testbox, not GitHub Actions.
  "Auffi_0.8.0_amd64.deb",
  "Auffi-0.8.0-1.x86_64.rpm",
  "Auffi_0.8.0_amd64.AppImage",
  "Auffi_0.8.0_x64-setup.exe",
  "Auffi_0.8.0_x64_en-US.msi",
  "Auffi_0.8.0_x64_portable.exe",
  // 0.7.6 — released 2026-11-17. X11 capture at 60 fps (MIT-SHM), faster
  // BGRA->I420 conversion, bitrate ceiling 5 Mbps; unattended viewer TURN
  // credentials bound to a per-confirm token (gh #152).
  "Auffi_0.7.6_amd64.deb",
  "Auffi-0.7.6-1.x86_64.rpm",
  "Auffi_0.7.6_amd64.AppImage",
  "Auffi_0.7.6_x64-setup.exe",
  "Auffi_0.7.6_x64_en-US.msi",
  "Auffi_0.7.6_x64_portable.exe",
  // 0.7.5 — released 2026-11-17. Linux packaging release: libvpx linked
  // statically (the 0.7.4 .deb did not start on Ubuntu 26.04), GStreamer
  // runtime declared as a package dependency.
  "Auffi_0.7.5_amd64.deb",
  "Auffi-0.7.5-1.x86_64.rpm",
  "Auffi_0.7.5_amd64.AppImage",
  "Auffi_0.7.5_x64-setup.exe",
  "Auffi_0.7.5_x64_en-US.msi",
  "Auffi_0.7.5_x64_portable.exe",
  // 0.7.4 — released 2026-11-17. Security release: WebRTC stack on
  // webrtc-rs 0.21 (fixes RUSTSEC-2026-0387), unattended viewers get TURN
  // credentials only after the password verified (gh #149), brand-mark icon.
  "Auffi_0.7.4_amd64.deb",
  "Auffi-0.7.4-1.x86_64.rpm",
  "Auffi_0.7.4_amd64.AppImage",
  "Auffi_0.7.4_x64-setup.exe",
  "Auffi_0.7.4_x64_en-US.msi",
  "Auffi_0.7.4_x64_portable.exe",
  // 0.7.3 — released 2026-11-14. Reliability release from a full review:
  // the sharer starts hidden in the tray on autostart, a second launch
  // surfaces the running one, quitting tells the helper at once, unattended
  // TURN credentials are budgeted (gh #139), patched dependencies.
  "Auffi_0.7.3_amd64.deb",
  "Auffi-0.7.3-1.x86_64.rpm",
  "Auffi_0.7.3_amd64.AppImage",
  "Auffi_0.7.3_x64-setup.exe",
  "Auffi_0.7.3_x64_en-US.msi",
  "Auffi_0.7.3_x64_portable.exe",
  // 0.7.2 — released 2026-10-23. Security and reliability release from a
  // full review: no relay time limit any more, sharer-to-helper file sends
  // wait for Annehmen, the unattended sharer checks its own password result,
  // merged TLS roots for every REST call, Tauri 2.12 and patched TLS crates.
  "Auffi_0.7.2_amd64.deb",
  "Auffi-0.7.2-1.x86_64.rpm",
  "Auffi_0.7.2_amd64.AppImage",
  "Auffi_0.7.2_x64-setup.exe",
  "Auffi_0.7.2_x64_en-US.msi",
  "Auffi_0.7.2_x64_portable.exe",
  // 0.7.1 — released 2026-09-02. Maintenance release from a full review of the
  // code: file transfers wait for Annehmen, ICE candidates that overtake the
  // answer no longer abort a connect, held keys are released on window blur,
  // the unattended heartbeat comes up at launch, and a long tail of smaller
  // fixes down to low severity.
  "Auffi_0.7.1_amd64.deb",
  "Auffi-0.7.1-1.x86_64.rpm",
  "Auffi_0.7.1_amd64.AppImage",
  "Auffi_0.7.1_x64-setup.exe",
  "Auffi_0.7.1_x64_en-US.msi",
  "Auffi_0.7.1_x64_portable.exe",
  // 0.7.0 — released 2026-08-31. Congestion control: the encoder bitrate now
  // follows what the link actually carries (gh #120) instead of pushing a
  // fixed 2 Mbps into it.
  "Auffi_0.7.0_amd64.deb",
  "Auffi-0.7.0-1.x86_64.rpm",
  "Auffi_0.7.0_amd64.AppImage",
  "Auffi_0.7.0_x64-setup.exe",
  "Auffi_0.7.0_x64_en-US.msi",
  "Auffi_0.7.0_x64_portable.exe",
  // 0.6.9 — released 2026-08-31. Fixes a black screen for the helper when the
  // shared screen is static: the only keyframe was emitted before the peer
  // connected, and nothing could ask for another one.
  "Auffi_0.6.9_amd64.deb",
  "Auffi-0.6.9-1.x86_64.rpm",
  "Auffi_0.6.9_amd64.AppImage",
  "Auffi_0.6.9_x64-setup.exe",
  "Auffi_0.6.9_x64_en-US.msi",
  "Auffi_0.6.9_x64_portable.exe",
  // 0.6.7 — released 2026-08-29. Unattended connection telemetry (gh #109)
  // and the device-id now showing in the sharer's status line. Carries the
  // 0.6.6 TLS trust-anchor fix and the 0.6.5 security fixes.
  "Auffi_0.6.7_amd64.deb",
  "Auffi-0.6.7-1.x86_64.rpm",
  "Auffi_0.6.7_amd64.AppImage",
  "Auffi_0.6.7_x64-setup.exe",
  "Auffi_0.6.7_x64_en-US.msi",
  "Auffi_0.6.7_x64_portable.exe",
  // 0.6.6 — released 2026-08-28. TLS trust anchors are now merged (OS store +
  // bundled Mozilla set): rustls trusted the OS store alone, which Windows
  // populates lazily, so the sharer could not connect at all on machines whose
  // store lacked ISRG Root X2 while the browser on the same machine worked.
  // Carries the 0.6.5 security fixes too (see below).
  "Auffi_0.6.6_amd64.deb",
  "Auffi-0.6.6-1.x86_64.rpm",
  "Auffi_0.6.6_amd64.AppImage",
  "Auffi_0.6.6_x64-setup.exe",
  "Auffi_0.6.6_x64_en-US.msi",
  "Auffi_0.6.6_x64_portable.exe",
  // 0.6.5 — released 2026-08-28. Security + reliability: unauthenticated
  // WS-frame DoS on the signaling server, revoke/deactivate now end a live
  // remote-control session, suspension cuts unattended access, pause hotkey
  // releases held input. Linux + Windows via CI (release.yml), portable
  // included (build-sharer.yml stages it). All download buttons are now
  // ?tag=-pinned, so none of these depend on being `latest`.
  "Auffi_0.6.5_amd64.deb",
  "Auffi-0.6.5-1.x86_64.rpm",
  "Auffi_0.6.5_amd64.AppImage",
  "Auffi_0.6.5_x64-setup.exe",
  "Auffi_0.6.5_x64_en-US.msi",
  "Auffi_0.6.5_x64_portable.exe",
  // 0.6.4 — released 2026-07-02, das derzeit EINZIGE Release auf GitHub
  // (ältere Releases wurden dort gelöscht). Sharer reliability: unattended
  // multi-viewer fix, heartbeat reconnect-backoff reset, relay-time warning
  // (the relay limit itself is gone since v0.7.2),
  // x11 capture logs via dbg_log. Linux + Windows via CI (release.yml).
  // Portable now also built by CI (build-sharer.yml stages
  // target/release/auffi-sharer.exe) — served ?tag=v0.6.4-pinned (the
  // portable is not latest-tracked).
  "Auffi_0.6.4_amd64.deb",
  "Auffi-0.6.4-1.x86_64.rpm",
  "Auffi_0.6.4_amd64.AppImage",
  "Auffi_0.6.4_x64-setup.exe",
  "Auffi_0.6.4_x64_en-US.msi",
  "Auffi_0.6.4_x64_portable.exe",
  // 0.6.3 — released 2026-06-22. VP8 realtime-encoder tuning fixes laggy
  // capture on Windows servers / RDP / GPU-less hosts. Linux + Windows via CI.
  "Auffi_0.6.3_amd64.deb",
  "Auffi-0.6.3-1.x86_64.rpm",
  "Auffi_0.6.3_amd64.AppImage",
  "Auffi_0.6.3_x64-setup.exe",
  "Auffi_0.6.3_x64_en-US.msi",
  // Portable single-exe — built locally (the release CI only bundles NSIS +
  // MSI), uploaded to the v0.6.3 release manually. Served ?tag=v0.6.3-pinned.
  "Auffi_0.6.3_x64_portable.exe",
  // 0.6.2 — released 2026-06-22. Windows capture fix (COM apartment + GDI/RDP
  // fallback for E_NOINTERFACE), visible code-expiry, security hardening.
  "Auffi_0.6.2_amd64.deb",
  "Auffi-0.6.2-1.x86_64.rpm",
  "Auffi_0.6.2_amd64.AppImage",
  "Auffi_0.6.2_x64-setup.exe",
  "Auffi_0.6.2_x64_en-US.msi",
  // 0.6.0 — released 2026-06-16. Geo-country in confirm dialog, Calm-Fresh
  // sharer recast, security guards. Release inzwischen auf GitHub gelöscht —
  // Eintrag bleibt nur für die Counter-Persistenz (Upstream-Fetch → 502).
  "Auffi_0.6.0_amd64.deb",
  "Auffi-0.6.0-1.x86_64.rpm",
  "Auffi_0.6.0_amd64.AppImage",
  "Auffi_0.6.0_x64-setup.exe",
  "Auffi_0.6.0_x64_en-US.msi",
  // 0.5.0 — released 2026-05-29. Security + UX review. Linux built locally,
  // Windows via the build box; promoted to `latest` once all 6 were uploaded.
  "Auffi_0.5.0_amd64.deb",
  "Auffi-0.5.0-1.x86_64.rpm",
  "Auffi_0.5.0_amd64.AppImage",
  "Auffi_0.5.0_x64-setup.exe",
  "Auffi_0.5.0_x64_en-US.msi",
  // 0.4.5 — released 2026-05-21. Update-Notifier + Download-Proxy
  // (Downloads laufen direkt über auffi.app, Counter wird server-side
  // beim Stream-Start gebumpt). Linux + Windows ab dem ersten Tag.
  "Auffi_0.4.5_amd64.deb",
  "Auffi-0.4.5-1.x86_64.rpm",
  "Auffi_0.4.5_amd64.AppImage",
  "Auffi_0.4.5_x64-setup.exe",
  "Auffi_0.4.5_x64_en-US.msi",
  // 0.4.4 — Counter-Persistenz; Hrefs gibt's nicht mehr in download/.
  "Auffi_0.4.4_amd64.deb",
  "Auffi-0.4.4-1.x86_64.rpm",
  "Auffi_0.4.4_amd64.AppImage",
  "Auffi_0.4.4_x64-setup.exe",
  "Auffi_0.4.4_x64_en-US.msi",
  // 0.4.3 + 0.4.2 — gehalten für Counter-Persistenz + Backwards-Compat
  // von gecachten URLs.
  "Auffi_0.4.3_amd64.deb",
  "Auffi-0.4.3-1.x86_64.rpm",
  "Auffi_0.4.3_amd64.AppImage",
  "Auffi_0.4.2_amd64.deb",
  "Auffi-0.4.2-1.x86_64.rpm",
  "Auffi_0.4.2_amd64.AppImage",
  "auffi-sharer-windows-x64.exe",
  "auffi-sharer-windows-x64-setup.exe",
  "Auffi_0.4.2_x64_en-US.msi",
]);

/**
 * Where the proxy fetches release assets from. Production points at the
 * GitHub-releases CDN; tests inject a stub or point `baseUrl` at a local
 * server so they neither hit the network nor depend on the actual asset
 * being uploaded.
 *
 * If `tag` is provided, the asset is fetched from that specific release
 * tag (`/releases/download/<tag>/<asset>`). Otherwise it falls back to
 * the symlink (`/releases/latest/download/<asset>`). Pinning is needed
 * when an asset only exists in a prior release (e.g. Windows builds
 * lagging behind Linux releases) — without it, a `latest`-link would
 * 404 once `latest` no longer carries that asset.
 *
 * `follow` on redirect: GitHub 302s the request to the S3-CDN URL with
 * the actual bytes.
 */
export function createUpstreamFetcher(opts: {
  baseUrl: string;
  headersTimeoutMs: number;
}): (asset: string, tag?: string) => Promise<Response> {
  return async (asset, tag) => {
    const slug = tag
      ? `releases/download/${encodeURIComponent(tag)}`
      : "releases/latest/download";
    // Bounds the headers phase only. Without it a half-open GitHub/S3 hop
    // (TCP up, headers never sent) parks the client's request and an undici
    // socket for undici's ~5 min default. The timer must be cleared once the
    // headers arrive: fetch's signal also aborts the body, and a 270 MB
    // installer streams for minutes on an ordinary line.
    const headers = new AbortController();
    const timer = setTimeout(
      () => headers.abort(new DOMException("upstream sent no headers", "TimeoutError")),
      opts.headersTimeoutMs,
    );
    try {
      return await fetch(`${opts.baseUrl}/${slug}/${encodeURIComponent(asset)}`, {
        redirect: "follow",
        signal: headers.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Allow only `vMAJOR.MINOR.PATCH` tags. Stops a malicious request from
 * pointing `?tag=` at an arbitrary URL fragment (`?tag=../../../etc`).
 * The proxy still URL-encodes the segment, but defence-in-depth.
 */
const VALID_TAG = /^v\d+\.\d+\.\d+$/;

/**
 * Defence-in-depth for the `Content-Disposition` filename. `asset` is
 * already constrained to `KNOWN_ASSETS` (all `[A-Za-z0-9._-]`), so this
 * is a no-op today — but it means a future allow-list entry containing a
 * quote or CR/LF can never turn into a response-header injection.
 */
function safeFilename(asset: string): string {
  return asset.replace(/[^A-Za-z0-9._-]/g, "_");
}

export interface DownloadRoutesOptions {
  /** Inject a custom upstream fetcher (used by tests). */
  upstreamFetcher?: (asset: string, tag?: string) => Promise<Response>;
}

export function registerDownloadRoutes(
  app: FastifyInstance,
  db: Db,
  opts: DownloadRoutesOptions = {},
): void {
  const upstreamFetcher =
    opts.upstreamFetcher ??
    createUpstreamFetcher({ baseUrl: "https://github.com/phash/auffi", headersTimeoutMs: 15_000 });
  /**
   * GET /api/downloads — public, returns the click-count for every
   * known asset (zero for assets nobody has clicked yet so the viewer
   * can render a stable list without conditional template logic).
   */
  app.get("/api/downloads", async (_req: FastifyRequest, reply: FastifyReply) => {
    const rows = db
      .prepare<[], { asset_name: string; count: number }>(
        "SELECT asset_name, count FROM download_counts",
      )
      .all();
    const counts: Record<string, number> = {};
    for (const a of KNOWN_ASSETS) counts[a] = 0;
    for (const r of rows) {
      if (KNOWN_ASSETS.has(r.asset_name)) counts[r.asset_name] = r.count;
    }
    return reply.status(200).send({ counts });
  });

  /**
   * GET /api/downloads/file/:asset — stream-through proxy.
   *
   * Replaces the client-side fire-and-forget POST + GH-redirect pattern
   * with a server-side stream so (a) the counter increments are
   * authoritative (no JS dependency, no double-count from refresh)
   * and (b) the user-visible download URL stays on auffi.app.
   *
   * Counter is only bumped AFTER upstream returns 2xx so a Github
   * outage / bad asset name doesn't inflate the metric.
   *
   * 30/min/IP — counter-flooding wants the per-IP cap, and a determined
   * user wouldn't download a 200 MB file 30× per minute anyway.
   */
  app.get<{ Params: { asset: string }; Querystring: { tag?: string } }>(
    "/api/downloads/file/:asset",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const { asset } = req.params;
      if (!asset || !KNOWN_ASSETS.has(asset)) {
        return reply
          .status(404)
          .send({ error: "unknown-asset", message: "asset is not on the allow-list" });
      }
      const tag = req.query.tag;
      if (tag !== undefined && !VALID_TAG.test(tag)) {
        return reply
          .status(400)
          .send({ error: "invalid-tag", message: "tag must match vMAJOR.MINOR.PATCH" });
      }

      // HEAD-Short-Circuit: link-preview-Crawler oder Monitoring sollen
      // weder den Download-Counter bumpen noch die volle Datei aus dem
      // Upstream durchstreamen. Real-Downloads kommen über GET. Headers
      // entsprechen einem hypothetischen erfolgreichen GET, damit
      // `curl -I` und Uptime-Checker korrekt informiert sind.
      if (req.method === "HEAD") {
        reply.header("content-type", "application/octet-stream");
        reply.header("content-disposition", `attachment; filename="${safeFilename(asset)}"`);
        return reply.status(200).send();
      }

      // A network-level rejection (DNS, ECONNRESET, TLS, the timeout above)
      // is the same upstream outage as a non-2xx: 502, not Fastify's 500.
      let upstream: Response;
      try {
        upstream = await upstreamFetcher(asset, tag);
      } catch (err) {
        req.log.warn({ err, asset }, "download upstream fetch failed");
        return reply
          .status(502)
          .send({ error: "upstream-unavailable", message: "could not fetch asset" });
      }
      if (!upstream.ok || !upstream.body) {
        // Release the connection: a non-ok response with a body (GitHub
        // 404 page, S3 error XML) would otherwise keep the undici stream
        // reserved until GC under repeated failures.
        void upstream.body?.cancel().catch(() => {});
        return reply
          .status(502)
          .send({ error: "upstream-unavailable", message: "could not fetch asset" });
      }

      const now = Date.now();
      db.prepare(
        `INSERT INTO download_counts (asset_name, count, updated_at)
              VALUES (?, 1, ?)
         ON CONFLICT (asset_name) DO UPDATE
              SET count = count + 1, updated_at = excluded.updated_at`,
      ).run(asset, now);

      // Force `application/octet-stream` independent of upstream's
      // Content-Type — defence-in-depth gegen MIME-Confusion. Sollte
      // GitHubs S3-CDN jemals einen 2xx mit text/html-Body liefern
      // (Edge-Case: CDN-Fehler-Page mit 200-Statuscode), würde der
      // Browser ihn als HTML rendern wenn wir den Header
      // weiterleiten. Attachment-Disposition + octet-stream zwingt
      // den Download-Pfad immer, egal was der Upstream sagt.
      reply.header("content-type", "application/octet-stream");
      reply.header("content-disposition", `attachment; filename="${safeFilename(asset)}"`);
      // Plus expliziter nosniff fuer die direkte Antwort — der Caddy-
      // Reverse-Proxy setzt das ohnehin global, aber doppelt haelt
      // besser und macht den Schutz auf der Route sichtbar.
      reply.header("x-content-type-options", "nosniff");
      const len = upstream.headers.get("content-length");
      if (len) reply.header("content-length", len);

      return reply.send(upstream.body);
    },
  );
}
