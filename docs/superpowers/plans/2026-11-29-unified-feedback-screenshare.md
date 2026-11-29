# Unified Feedback (mrd-report-1): Auffi Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auffi reports bugs and feedback through protocol `mrd-report-1` into the central pzweb tracker (`product=auffi`). Every surface can report, including anonymous ad-hoc users: viewer, static pages, dashboard and sharer. The old account-bound feedback system (table `feedback`, admin inbox, reply mails) is removed.

**Architecture:** The Auffi backend is the only proxy. `POST /api/report/preview` sanitizes and composes the full payload and returns it. The dialog shows that payload. `POST /api/report/send` receives exactly the previewed strings back, sanitizes them again (idempotent, so unchanged), adds the reporting key and forwards a multipart POST to `{REPORT_BASE}/v1/reports`. One vanilla-JS dialog (`viewer/public/report-dialog.js`) serves all four surfaces. A sync script copies it to dashboard and sharer, and a guard test keeps the copies identical. The sharer plugs in a Tauri transport because its webview CSP allows only `connect-src 'self' ipc:`.

**Tech Stack:** Node 26 / Fastify 5 / vitest (backend), vanilla JS + vitest/jsdom (dialog), Vite + TS (viewer, dashboard, sharer webview), Rust / Tauri 2 (sharer commands), Playwright (viewer E2E).

**Spec:** pzweb `docs/superpowers/specs/2026-11-17-unified-feedback-design.md` (§5, Auffi = item 10), protocol contract pzweb `docs/protocols/mrd-report-1/README.md`, master plan pzweb `docs/superpowers/plans/2026-11-17-unified-feedback-master.md` (row 14, 7-point client contract, review protocol). Reference sanitizer: pzweb `docs/protocols/mrd-report-1/conformance/port.js`. Vectors at pzweb `main` commit `69dac50` (53 rules, 259 cases).

## Global Constraints

**Fixed by spec or user decision (do not reopen):**
- Product slug `auffi`, kind `other`. Screenshots are allowed (`.png .jpg .jpeg`, client cap 5 MB). The client still sanitizes every text it sends.
- Protocol id exactly `mrd-report-1`. Endpoint `POST {REPORT_BASE}/v1/reports`, multipart, all text values as form fields, attachment as file part `attachment`.
- `REPORT_BASE` default `https://report.mr-development.de` (env `REPORT_BASE_URL`). Fall back to `https://praxiszeit.mr-development.de` **only** on a DNS or TLS error, **at most once**. Never fall back on an HTTP status, connection reset or timeout. Allowed hosts are exactly these two. Any other `REPORT_BASE_URL` fails backend startup with a clear error.
- Reporting key from env `REPORT_KEY` (`mrk_auffi_…`). It is already issued in pzweb prod. The plaintext lives in `~/.config/mrd-report-keys` (line `auffi=`). **Empty key = reporting disabled:** preview still works, send answers `503 {"error":"report-disabled"}`, and the dialog offers the save-file path. Self-hosted AGPL forks therefore never report into the MRD tracker by default. The key never appears in logs, errors, previews or saved files. Preview shows `mrk_auffi_… (nicht angezeigt)`.
- `component`: `viewer` (viewer app), `website` (static pages), `dashboard`, `sharer`.
- `app_version`: the sharer sends its `CARGO_PKG_VERSION`. Web components get `web-<sha>` from backend env `AUFFI_BUILD_SHA`. In `docker-compose.prod.yml`, set `AUFFI_BUILD_SHA: ${APP_VERSION:-dev}` for the backend. `APP_VERSION` is the image tag that deploy.sh already sets.
- `os`: browser surfaces use `truncateUserAgent()` (`backend/src/feedback/user_agent.ts`, moved to `backend/src/report/user_agent.ts`), cut to 32 characters. The sharer sends `linux`/`windows` + arch.
- `install_id`: UUIDv4, one per installation. Browser surfaces share localStorage key `auffi_report_install_id` (same origin `auffi.app`, dashboard under `/dashboard/`). When storage is unavailable, keep an in-memory id for the page lifetime. The sharer stores it in the plugin-store key `report_install_id`. The backend rejects a non-UUID with 400.
- Kinds: dialog offers „Fehler“ (`bug`) / „Feedback“ (`feedback`). The program-proposed entries next to error messages open with `crash` preselected and the error text filled in.
- Limits: title ≤ 200, description ≤ 20000 after sanitizing, user free text ≤ 4000, log extract ≤ 200 lines and ≤ 2000 characters per line, outbound timeout ≤ 15 s total (including the fallback).
- Preview = sent: sanitize **once over the fully composed description** and separately over the title, never part by part (protocol §10.2).
- Description layout, exactly (protocol §7):
  ```
  <Freitext>

  ---- Kontext (automatisch) ----
  Produkt: Auffi <app_version> (stable)
  System: <os>, Installationsart: <saas|desktop>
  Zeit: <ISO-8601 UTC>
  Komponente: <component>
  Seite: <path, website/viewer/dashboard only, no query string>
  Fehler: <lastError, line omitted when absent>
  Protokoll (bereinigt, letzte N Zeilen):
  <lines, block omitted when no log>
  ```
  `Installationsart` is `desktop` for the sharer and `saas` otherwise.
- On 201, show `ref` and link „Bekannte Probleme ansehen“ → `https://praxiszeit.mr-development.de/app/bugs?product=auffi`. On every failure, show „Senden fehlgeschlagen – als Datei speichern?“ and download the previewed payload as `.txt`. Input is never discarded. No automatic retry.
- Backend persists **nothing** from a report: no DB row, no log line with title, description or email. Fastify request logs already contain only the URL. Keep it that way: no `req.body` in any log.
- Copy is German first, English on `/en/` pages (`<html lang>`), du-form like the rest of the viewer.
- Static pages: no inline `<style>`/`<script>`. The dialog is an external file. CSP is unchanged: `script-src 'self'` and `connect-src 'self'` cover `/api/report/*`.
- Library versions: no new dependency is needed. Node `fetch`/`FormData`/`Blob` and the existing `reqwest` client via `tls_roots::http_client()` cover everything. If one becomes necessary, use the latest stable, pinned exactly.
- Branch `feat/unified-feedback`. PR at the end, merge only with Manuel's approval. All suites run on testbox via `tb-run` (CLAUDE.md). A single vitest file < 30 s may run locally.

**Plan decisions (made while planning):**
- One install-wide in-house rate limit before forwarding: `send` 5/hour and `preview` 30/10 min per `rateLimitKey(ip)` (IPv6 bundled to /64, `backend/src/rate-limit.ts`). This is the abuse brake for the now-anonymous surface. pzweb additionally limits 20/hour per product and connection, and all Auffi reports leave from the backend IP. Upstream 429 maps to the save-file path.
- The screenshot travels from client to backend as base64 in JSON (`{name, mime, dataBase64}`). Route `bodyLimit` is 8 MiB on `send`. The backend checks magic bytes (PNG `89 50 4E 47`, JPEG `FF D8 FF`) and size ≤ 5 MB. `preview` never receives image bytes, only `{name, size}` for the attachment line.
- Old `feedback` rows (2 in prod) are dropped with the table. Before the migration runs on prod, the executor reads both rows and pastes them as a comment into the PR. The rows are not imported into pzweb.

## Review Focus

1. **Backend IP shares pzweb's 20/hour product limit:** a burst of reports gets upstream 429 → dialog shows the save-file path with the preview intact. Test: Task 3 `maps upstream 429 to a save-file result without retry`.
2. **Anonymous flood against `/api/report/send`:** the 6th send from one /64 within an hour → local 429 before any upstream call. A 6 MB or non-PNG/JPEG screenshot → 413/400 before any upstream call. Tests: Task 4 `limits send to 5 per hour per /64`, `rejects oversized screenshot`, `rejects screenshot with wrong magic bytes`.
3. **localStorage throws (Safari private mode, blocked site data):** the dialog still opens, uses an in-memory install id and sends. Test: Task 6 `works when localStorage throws`.
4. **Sharer debug log with IPs, ICE candidates, a 9-digit code and a bearer token:** none reaches the preview unmasked. Test: Task 1 Auffi vectors (real `dbg_log` lines), Task 4 `preview masks a real sharer log tail`.
5. **`REPORT_KEY` unset (local dev, self-hosted forks):** preview works, send → 503 `report-disabled`, zero outbound requests, dialog offers save-file. Tests: Task 4 `send without key returns 503 and makes no request`, Task 6 `shows save-file path on 503`.

---

## File Structure

| File | Responsibility |
|---|---|
| `backend/src/report/sanitize.ts` (new) | TS port of pzweb `conformance/port.js`: `sanitizeReportText`, `findPatientData`, loads rules from the vectors JSON |
| `backend/src/report/rules/sanitize-vectors.json` (new) | Byte copy of pzweb vectors @ `69dac50` (runtime rules, also the test source) |
| `backend/src/report/rules/auffi-sanitize.json` (new) | Auffi rules + cases, same schema |
| `backend/src/report/payload.ts` (new) | Compose title/description/fields, enforce limits |
| `backend/src/report/client.ts` (new) | Multipart transport, single DNS/TLS fallback, result mapping |
| `backend/src/report/handlers.ts` (new) | `/api/report/preview`, `/api/report/send`, validation, rate limits |
| `backend/src/report/user_agent.ts` (moved) | `truncateUserAgent` (from `feedback/`) |
| `backend/migrations/0016_drop_feedback.sql` (new) | Drop `feedback` + its audit rows |
| `viewer/public/report-dialog.{js,css}` (new) | The one dialog: form → preview → result / save-file |
| `viewer/scripts/report-ui-sync.mjs` (new) | Copy dialog to `dashboard/public/`, `sharer/public/` (`--check` mode) |
| `viewer/src/report-log.ts` (new) | 200-line ring buffer of viewer connect events/errors |
| `sharer/src/report.ts` (new) | Tauri transport + install id + entry wiring |
| `sharer/src-tauri/src/report_cmd.rs` (new) | `report_preview`, `report_send`, `report_log_tail`, `report_save_file` |
| Removed | `backend/src/feedback/handlers.ts`, `backend/src/admin/feedback.ts`, feedback mailer/template, `viewer/public/feedback-fab.{js,css}`, `dashboard/src/components/feedback-fab.ts`, `dashboard/src/views/admin-feedback.ts`, `sharer/src/feedback-fab.ts`, `unattended_submit_feedback` |

---

### Task 1: Sanitizer port with shared vectors and Auffi rules

**Files:**
- Create: `backend/src/report/sanitize.ts`, `backend/src/report/rules/sanitize-vectors.json`, `backend/src/report/rules/auffi-sanitize.json`
- Test: `backend/tests/report-sanitize.test.ts`

**Interfaces:**
- Produces: `sanitizeReportText(text: string): string` (shared rules, then Auffi rules, up to 4 passes until unchanged), `findPatientData(text: string): string[]`, `REPORT_TEXT_TOKENS = ["<email>","<ip>","<secret>","<user>","<patient>","<code>"] as const`.

- [ ] **Step 1: Copy vectors** — `git -C ~/claude/pzweb show 69dac50:docs/protocols/mrd-report-1/sanitize-vectors.json > backend/src/report/rules/sanitize-vectors.json`. Make sure the build copies `src/report/rules/*.json` to `dist/` (check `backend/tsconfig.json`/Dockerfile; add a copy step if `tsc` does not emit JSON).
- [ ] **Step 2: Write `auffi-sanitize.json`** (same schema). Rules: `auffi_session_code` `\b\d{3}-\d{3}-\d{3}\b` → `<code>`; `auffi_device_token` `\b(token|device_token|bearer)([ \t]*[=:][ \t]*|[ \t]+)[A-Za-z0-9_\-\.]{16,}` (flags `i`) → `{1}{2}<secret>`; `auffi_ice_candidate` `(candidate:\S+ \d \S+ \d+ )\S+( \d+)` → `{1}<ip>{2}` (covers `.local` mDNS names and IPv6). Cases: at least one per rule, built from **real** lines grepped from a `--debug` `auffi-debug.log` and from `backend` log formats (e.g. `[webrtc] local candidate: candidate:1 1 udp 2130706431 192.168.178.20 50123 typ host`, `[heartbeat] connect wss://auffi.app/signal?…`).
- [ ] **Step 3: Failing tests** in `report-sanitize.test.ts`: per pzweb conformance rules, for every case in both JSON files: `sanitizeReportText(input) === expected`, `sanitizeReportText(expected) === expected`, `(findPatientData(input).length > 0) === patient_data`, `findPatientData(expected)` is `[]`. Plus `test("vector file is mrd-report-1 with ≥ 53 rules and ≥ 259 cases")`.
- [ ] **Step 4: Run** `cd backend && npx vitest run tests/report-sanitize.test.ts` → FAIL (module missing).
- [ ] **Step 5: Implement `sanitize.ts`** as a typed port of `port.js` (flag `u`, ANSI/CRLF normalization, `conds`, the `trimEnd` loop, the RangeError catch: on `RangeError`, throw `ReportSanitizeError`, and the caller answers 422 instead of sending unsanitized text). Header comment: source repo/path/commit, "update together with rules/sanitize-vectors.json".
- [ ] **Step 6: Run** → all PASS.
- [ ] **Step 7: Commit** `feat(report): port mrd-report-1 sanitizer with shared and Auffi vectors`

### Task 2: Payload builder

**Files:**
- Create: `backend/src/report/payload.ts`
- Test: `backend/tests/report-payload.test.ts`

**Interfaces:**
- Consumes: `sanitizeReportText` (Task 1).
- Produces:
  ```ts
  type ReportComponent = "viewer" | "website" | "dashboard" | "sharer";
  type ReportKind = "bug" | "feedback" | "crash";
  interface ReportInput { kind: ReportKind; title: string; text: string; component: ReportComponent;
    appVersion: string; os: string; installId: string; contactEmail?: string;
    page?: string; lastError?: string; log?: string[]; attachment?: { name: string; size: number } }
  interface ReportPreview { title: string; description: string;
    fields: { protocol: "mrd-report-1"; product: "auffi"; kind: ReportKind; component: ReportComponent;
      app_version: string; os: string; channel: "stable"; install_id: string; contact_email?: string };
    attachment?: { name: string; size: number }; credential: "mrk_auffi_… (nicht angezeigt)" }
  function buildPreview(input: ReportInput, now: Date): ReportPreview
  function resanitize(p: Pick<ReportPreview,"title"|"description">): { title: string; description: string }
  const LIMITS = { title: 200, description: 20000, text: 4000, logLines: 200, logLineChars: 2000 } as const;
  ```

- [ ] **Step 1: Failing tests:** `composes the exact protocol §7 layout` (snapshot of the full description for a sharer input with log and lastError, `now = 2026-11-29T10:00:00Z`); `omits Fehler/Protokoll/Seite lines when absent`; `sanitizes once over the composed description` (an email split across text and lastError is masked); `keeps only the last 200 log lines and cuts each to 2000 chars`; `description never exceeds 20000 after sanitizing` (4000-char text + 200×2000-char log → the log block is cut from the top until it fits); `strips query string from page`; `resanitize is idempotent on a preview`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(report): compose mrd-report-1 payload with context block`

### Task 3: Transport client

**Files:**
- Create: `backend/src/report/client.ts`
- Test: `backend/tests/report-client.test.ts` (local `node:http` stub per protocol §12: `__status=<code>` in the title, `__status=slow`)

**Interfaces:**
- Produces:
  ```ts
  interface ReportClientConfig { baseUrl: string; fallbackUrl: string; key: string; timeoutMs: number }
  type SendResult = { ok: true; ref: string } | { ok: false; status: number | null; detail?: string };
  function parseReportBaseUrl(raw: string | undefined): string // throws on hosts outside the allowlist
  function createReportClient(cfg: ReportClientConfig): { send(p: ReportPreview, attachment?: { name: string; mime: string; bytes: Uint8Array }): Promise<SendResult> }
  ```
- Multipart is built with `FormData`. The file part is a `Blob` with the mime type. `User-Agent: Auffi-Backend` (Matomo lesson: never rely on undici's default).

- [ ] **Step 1: Failing tests:** `201 returns ref`; `sends every field and the credential, never the key in any thrown error`; `maps 403/413/422/503/500 to ok:false with status and detail`; `maps upstream 429 to a save-file result without retry` (exactly 1 request); `timeout after ≤ 15 s total → status null` (use `timeoutMs: 200` with `__status=slow`); `falls back exactly once on DNS error` (base `https://nonexistent.invalid` via injected resolver/fetch seam → second request to fallback); `does not fall back on 5xx or timeout`; `parseReportBaseUrl rejects other hosts, paths, http://`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** DNS/TLS detection: `err.cause?.code` in `ENOTFOUND | EAI_AGAIN | CERT_* | ERR_TLS_* | UNABLE_TO_VERIFY_LEAF_SIGNATURE | DEPTH_ZERO_SELF_SIGNED_CERT`. The overall deadline is shared across both attempts. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(report): mrd-report-1 transport with single DNS/TLS fallback`

### Task 4: Routes, config and removal of the old feedback backend

**Files:**
- Create: `backend/src/report/handlers.ts`, `backend/migrations/0016_drop_feedback.sql`
- Move: `backend/src/feedback/user_agent.ts` → `backend/src/report/user_agent.ts` (+ its test)
- Delete: `backend/src/feedback/handlers.ts`, `backend/src/admin/feedback.ts`, `feedbackReplyTemplate`, `FeedbackMailer`, the feedback branches in `purge.ts` and `account/delete.ts`, `FEEDBACK_BEARER_*` env, tests `feedback.test.ts`, `feedback-rate-limit.test.ts`, admin feedback tests
- Modify: `backend/src/server.ts`, `docker-compose.prod.yml`, `.env.prod.example`, `docs/protocol.md` (§ REST: replace `POST /api/feedback` with the two new routes, exact request/response shapes)
- Test: `backend/tests/report-routes.test.ts`, update `db.test.ts`/`purge.test.ts`/account-delete tests

**Interfaces:**
- Consumes: Tasks 1–3, `rateLimitKey`/`checkIpRateLimit` from `rate-limit.ts`.
- Produces (wire contract for Tasks 6 and 9):
  - `POST /api/report/preview` body `{kind, title, text, component, installId, contactEmail?, page?, lastError?, log?, appVersion?, os?, attachment?: {name, size}}` → `200 ReportPreview`. `appVersion`/`os` are accepted only for `component: "sharer"`, otherwise the server derives them.
  - `POST /api/report/send` body `{preview: {title, description, fields}, screenshot?: {name, mime, dataBase64}}` → `201 {ref, boardUrl}` | `502 {error:"upstream", status: number|null, detail?}` | `503 {error:"report-disabled"}` | `429 {error:"rate-limited"}` | `400 {error, message}` | `413 {error:"too-large"}` | `422 {error:"unsanitizable"}`.
  - `registerReportRoutes(app, { client: ReportClient | null, buildSha: string, now?: () => Date, sendLimit?: RateLimitConfig, previewLimit?: RateLimitConfig })`. `client === null` means no key is set.

- [ ] **Step 1: Failing tests** (Fastify `inject`, client stubbed via the options seam, no network): `preview returns sanitized payload with web-<sha> app_version and UA-derived os`; `preview rejects non-UUID installId / unknown component / text > 4000 with 400`; `preview masks a real sharer log tail` (fixture lines from Task 1); `send forwards resanitized strings to the client`; `send without key returns 503 and makes no request`; `limits send to 5 per hour per /64` (two IPv6 addresses in the same /64 share the bucket); `rejects oversized screenshot` (413); `rejects screenshot with wrong magic bytes` (400); `upstream failure → 502 with status/detail`; `never logs title, description or email` (capture the Fastify logger stream and assert no body strings appear); `GET /api/feedback and /api/admin/feedback are gone (404)`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement handlers and wire in `server.ts`.** Read `REPORT_KEY`, `REPORT_BASE_URL` (`parseReportBaseUrl`, startup throws on a bad host), `AUFFI_BUILD_SHA`. Compose: `AUFFI_BUILD_SHA: ${APP_VERSION:-dev}`, `REPORT_KEY: ${REPORT_KEY:-}`. `.env.prod.example`: add `REPORT_KEY=` with a comment ("leer = Melden aus, z. B. für Self-Hoster").
- [ ] **Step 4: Migration `0016_drop_feedback.sql`:** `DELETE FROM audit_log WHERE target_type = 'feedback'; DROP TABLE IF EXISTS feedback;`. Update `db.test.ts` (table absent after migrate). Remove the feedback retention keys from `purge.ts` and their tests.
- [ ] **Step 5: Run** the full backend suite + `npm run typecheck` on testbox → green. The baseline shifts by the removed feedback tests; list removed vs added counts in the commit body.
- [ ] **Step 6: Commit** `feat(report)!: proxy reports to mrd-report-1 and drop the feedback inbox`

### Task 5: Dialog sync tooling

**Files:**
- Create: `viewer/scripts/report-ui-sync.mjs`, `viewer/tests/report-ui-sync.test.ts`
- Modify: `viewer/package.json` (`report-ui:sync`, `report-ui:check`)

- [ ] **Step 1: Failing test** `dashboard and sharer copies match viewer/public/report-dialog.{js,css}` (byte compare, mirrors `tokens-sync.test.ts`).
- [ ] **Step 2: Implement** the script (copy to `dashboard/public/report-dialog.{js,css}` and `sharer/public/report-dialog.{js,css}`, `--check` exits 1 on drift). Create both source files as empty placeholders here; Task 6 fills them, then runs sync.
- [ ] **Step 3: Run** → PASS. **Step 4: Commit** `chore(report): sync tooling for the shared report dialog`

### Task 6: The shared dialog

**Files:**
- Modify: `viewer/public/report-dialog.js`, `viewer/public/report-dialog.css` (+ synced copies)
- Test: `viewer/tests/report-dialog.test.ts` (jsdom; load the classic script via `new Function` / script element, mock `fetch`)

**Interfaces:**
- Produces global `window.AuffiReport`:
  ```ts
  interface ReportTransport { preview(body: object): Promise<Response-like {status, json()}>; send(body: object): Promise<…>; saveFile(name: string, text: string): Promise<void>; installId(): Promise<string> }
  AuffiReport.configure({ component, transport?, getContext?: () => Promise<{ log?: string[]; lastError?: string }>, contactEmail?: string })
  AuffiReport.mountFab(): void            // floating button „Problem melden“ / “Report a problem”
  AuffiReport.open(opts?: { kind?: "bug"|"feedback"|"crash"; lastError?: string }): void
  ```
  The default transport is `fetch("/api/report/…")`, localStorage install id and a Blob download for `saveFile`. Script is classic (no `type=module`) and auto-configures `component: "website"` when `configure` was never called before `DOMContentLoaded`.
- UI states: form (Art, Titel, Beschreibung, optional E-Mail with hint „nur wenn du eine Antwort möchtest“, checkbox „Technisches Protokoll anhängen“ default on, shown only when `getContext` yields a log, optional screenshot file input `.png,.jpg,.jpeg`) → preview (title, full description in `<pre>`, field list, credential hint, attachment name+size, buttons „Senden“/„Zurück“) → result (`ref` + link „Bekannte Probleme ansehen“) or failure („Senden fehlgeschlagen – als Datei speichern?“ + `detail` when present + „Als Datei speichern“ + „Zurück“). Focus trap and Escape close like `help-overlay.js`. Colors only from `design/tokens.css` variables. Strings in a DE/EN table keyed by `<html lang>`.
- Save-file content: `Titel: …\n\n<description>\n\n---- Felder ----\n<key>: <value>…`. Never includes the credential.

- [ ] **Step 1: Failing tests:** `opens without login and posts preview with installId`; `preview shows exactly the server description`; `send posts the previewed strings unchanged`; `201 shows ref and board link`; `shows save-file path on 503` / `on 502` / `on network error`; `save file contains the preview and no credential`; `works when localStorage throws`; `crash kind prefills lastError`; `English strings on lang=en`; `screenshot over 5 MB is refused client-side`.
- [ ] **Step 2: Run** `cd viewer && npx vitest run tests/report-dialog.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. Then `npm run report-ui:sync`.
- [ ] **Step 5: Commit** `feat(report): shared Problem-melden dialog with preview and save-file`

### Task 7: Viewer and static pages

**Files:**
- Create: `viewer/src/report-log.ts` (+ `viewer/tests/report-log.test.ts`)
- Modify: `viewer/index.html`, `viewer/en/index.html`, every page in `PAGES` of `viewer/tests/marketing-seo.test.ts` (+ download pages), `viewer/src/main.ts`, `viewer/src/ui.ts`
- Delete: `viewer/public/feedback-fab.js`, `viewer/public/feedback-fab.css`
- Test: `viewer/tests/marketing-seo.test.ts` (new assertion), `viewer/tests/e2e/report.spec.ts`

**Interfaces:**
- Produces: `createReportLog(max = 200): { push(line: string): void; lines(): string[] }` and a module singleton `reportLog`.

- [ ] **Step 1: Failing tests:** `report-log keeps the last 200 lines with ISO timestamps`; marketing guard `every page loads /report-dialog.js and links a „Problem melden“ trigger in the footer, none loads feedback-fab`.
- [ ] **Step 2: Implement.** Static pages: `<link rel="stylesheet" href="/report-dialog.css">`, `<script src="/report-dialog.js" defer></script>`, a footer `<button type="button" data-auffi-report>Problem melden</button>` (EN: “Report a problem”). The dialog binds `[data-auffi-report]`. The viewer app (`main.ts`) calls `configure({component:"viewer", getContext: () => ({log: reportLog.lines(), lastError})})` and `mountFab()`. `ui.ts` pushes into `reportLog` at every connect-state change, ICE-state change and error path (`friendlyJoinError` call sites at `ui.ts:973`/`:1014`, the connect timeouts). Next to each shown connect error it adds a link „Problem melden“ → `AuffiReport.open({kind:"crash", lastError: friendly})`.
- [ ] **Step 3: Run** viewer unit suite (single files locally, full suite on testbox). `npm run csp:check` must stay green, since no inline script changed.
- [ ] **Step 4: E2E** `report.spec.ts` against local backend (`reference_auffi_local_e2e_setup`, `REPORT_KEY` empty): open app → click FAB → fill → preview shows context block → send → save-file path visible. Run on testbox.
- [ ] **Step 5: Commit** `feat(viewer): Problem melden on the app and every static page`

### Task 8: Dashboard

**Files:**
- Modify: `dashboard/index.html` (load `/dashboard/report-dialog.{js,css}`), `dashboard/src/main.ts`, `dashboard/src/api.ts` (remove feedback + admin-feedback calls), `dashboard/src/views/admin-overview.ts` (drop „Feedback-Inbox“ tile), admin nav/route table
- Delete: `dashboard/src/components/feedback-fab.ts`, `dashboard/src/views/admin-feedback.ts` + their tests
- Test: `dashboard/tests/report-wiring.test.ts`

- [ ] **Step 1: Failing tests:** `configures component dashboard and prefills contact email from /api/me`; `mounts the FAB also when logged out`; `/admin/feedback route is gone`.
- [ ] **Step 2: Implement.** The contact email is prefilled but stays editable and clearable.
- [ ] **Step 3: Run** dashboard suite on testbox + `npm run build`. **Step 4: Commit** `feat(dashboard): report via mrd-report-1, drop the feedback inbox`

### Task 9: Sharer

**Files:**
- Create: `sharer/src-tauri/src/report_cmd.rs`, `sharer/src/report.ts` (+ `sharer/src/report.test.ts`)
- Modify: `sharer/src-tauri/src/lib.rs` (register commands), `sharer/index.html` (load `/report-dialog.{js,css}` from `sharer/public/`), `sharer/src/main.ts` (entry button + error-adjacent links)
- Delete: `sharer/src/feedback-fab.ts`, `unattended_submit_feedback` + `validate_feedback_body` in `unattended_cmd.rs` and their tests

**Interfaces:**
- Rust commands:
  - `report_preview(body: serde_json::Value) -> Result<(u16, serde_json::Value), String>`
  - `report_send(body: serde_json::Value) -> Result<(u16, serde_json::Value), String>`: POST to `{backend_http_base()}/api/report/{preview|send}` via `tls_roots::http_client()`, timeout 20 s, returns status + JSON body unchanged. Never logs bodies, only `dbg_log("[report] backend answered {status}")`.
  - `report_log_tail() -> Vec<String>`: last 256 KiB of `dbg_log_path()`, lossy UTF-8, NUL removed, ≤ 200 lines, each ≤ 2000 chars. Empty vec when the file is missing.
  - `report_save_file(name: String, text: String) -> Result<bool, String>`: save dialog via `DialogExt`. Returns false on cancel.
- `sharer/src/report.ts`: `installReport(): Promise<void>` configures `AuffiReport` with `component:"sharer"`, a transport over these commands, install id from plugin-store key `report_install_id` (created once with `crypto.randomUUID()`), `getContext` → `{log: await invoke("report_log_tail"), lastError}`. It also passes `appVersion` (from `getVersion()`) and `os` (`linux-x86_64`, `windows-x86_64`) into the preview body.

- [ ] **Step 1: Failing Rust tests** in `report_cmd.rs`: `tail_reads_only_last_256_kib_of_large_file` (3 MiB file), `tail_handles_no_newlines_and_nul_bytes`, `tail_caps_200_lines_and_2000_chars`, `tail_missing_file_is_empty`. Failing TS tests: `install id persists across calls`, `transport maps invoke result to {status,json}`, `context includes log tail`.
- [ ] **Step 2: Run** `cd sharer/src-tauri && cargo test --lib report_cmd` and `cd sharer && npx vitest run src/report.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Entry points: a „Problem melden“ button in the main window footer/about area, plus a link next to every error state `main.ts` renders (connection failed, capture failed, unattended errors) → `open({kind:"crash", lastError})`.
- [ ] **Step 4: Run** sharer-lib + sharer-js suites and `cargo clippy --lib --tests -- -D warnings` on testbox → green.
- [ ] **Step 5: Commit** `feat(sharer): report problems via the backend proxy`

### Task 10: Docs, privacy and contract surfaces

**Files:**
- Modify: `viewer/public/datenschutz/index.html` + EN legal page (feedback section: what is sent, that it goes via auffi.app to `report.mr-development.de` of the same operator, optional email, retention per pzweb, legal basis Art. 6(1)(f)/(a) for the optional email; remove the old account-feedback text), `docs/protocol.md` (already in Task 4; add the Tauri command note), `CLAUDE.md` (entry-point lines for `report/`, dialog sync command in Quick Commands, the DoD test baseline), `README.md` section „Problem melden“, `docs/footguns.md` § „Report proxy“ (backend IP shares the pzweb 20/h product limit; key empty = off; never log bodies; update the vectors copy when pzweb rules change)
- [ ] **Step 1:** Write the docs. If JSON-LD or inline scripts changed, run `npm run csp:check`. Run `marketing-seo.test.ts` (word-count guards).
- [ ] **Step 2: Commit** `docs(report): Problem melden, privacy notice and footguns`

### Task 11: Review, live check, PR

- [ ] **Step 1:** Run the master-plan review protocol on the whole branch: finders in five dimensions (correctness, security/privacy, protocol conformance, error/offline paths, tests), 2 skeptics per finding, fix ≤ medium with a regression test. Follow the CLAUDE.md session-cap rule: one medium verifier per medium finding. Add a second opinion via `~/.claude/scripts/mm-zweit -q review origin/main`.
- [ ] **Step 2:** Full gate on testbox: backend, viewer, dashboard, sharer-js, sharer-lib, clippy, ops tests, `tsc --noEmit` everywhere, `report-ui:check`, `csp:check`, `tokens:check`.
- [ ] **Step 3:** Read the 2 prod `feedback` rows (read-only script via stdin, CLAUDE.md pattern) and paste them into the PR body.
- [ ] **Step 4:** Open the PR `feat: report problems via mrd-report-1 (pzweb #14)`. After approval and merge: set `REPORT_KEY` in prod `.env.prod` from `~/.config/mrd-report-keys`, deploy, send one real report from the viewer, confirm the ref appears on the pzweb board with `product=auffi`, then close it there.
