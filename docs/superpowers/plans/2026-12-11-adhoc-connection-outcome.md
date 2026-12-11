# Ad-hoc-Verbindungsergebnis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pro Ad-hoc-Code in `code_events` festhalten, wie weit der Versuch kam (beigetreten → akzeptiert → Bild / Fehlschlag mit Grund), anonym, und im Admin-Dashboard als Funnel zeigen.

**Architecture:** Neue Spalten auf `code_events` (Migration 0017). Ein `CodeOutcomeTracker` (Backend, einziger DB-Schreiber) bekommt Ereignisse aus `SessionStore`-Observern und aus `signaling.ts`. Der Viewer meldet das Medien-Ergebnis mit einem neuen Frame `media-report`, aber nur wenn `peer-confirmed` `mediaReport: true` trägt. Eine Stats-Query liefert den Funnel an `/api/admin/stats/codes`, das Dashboard rendert ihn.

**Tech Stack:** Node + Fastify + `ws` + better-sqlite3 (Backend), Vite + TS (Viewer, Dashboard), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-adhoc-connection-outcome-design.md`

## Global Constraints

- Keine PII in der Zeile: kein Code-Wert, keine IP (auch nicht gekürzt), kein User-Agent, kein Land, keine Viewer-/Geräte-Kennung.
- Telemetrie stört nie den Flow: jeder DB-Fehler im Tracker wird geschluckt; ein ungültiger/unerwarteter `media-report` wird **still** verworfen (kein `error`-Frame — der Viewer behandelt `error` nach `peer-confirmed` als fatal).
- `media-report` ist rein beratend: steuert keinen Session-Zustand.
- Unattended bleibt unverändert (kein Tracker-Aufruf, kein `mediaReport`-Flag).
- Retention 365 Tage über bestehendes `purge.ts` (Zeile wird als Ganzes gelöscht) — nichts zu ändern, nur nicht brechen.
- Keine Weiterleitung an Matomo.
- `SessionStore` (`backend/src/codes.ts`) bleibt DB-frei.
- Backend-Antwort von `/api/admin/stats/codes` und `dashboard/src/api.ts` ändern sich im selben Commit.
- Projektregeln: TDD, keine `as any`, keine TODO/FIXME, kein toter Code, Conventional Commits, Commit-Trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Testläufe: Einzeltests lokal ok (< 30 s); volle Suiten über testbox (`tb-run`, siehe globale CLAUDE.md).

**Planabweichung von der Spec (bewusst, in Task 1 in der Spec nachgezogen):** `end_reason` ist „last wins“ (überschrieben, solange `connected_at` und `media_failure` NULL sind), nicht „erster Grund“. Sonst bliebe nach „Helfer 1 geht, Helfer 2 akzeptiert, Sharer bricht ab“ fälschlich `viewer-left` stehen.

## Review Focus

1. `media-report` von einem Socket, der nicht der aktuelle Viewer einer **bestätigten** Ad-hoc-Session ist (Sharer, unbestätigter Viewer, Unattended-Viewer, ungültige Felder) → still verworfen, Verbindung bleibt offen. Test: Task 3.
2. Doppelte/späte Reports: zweites `connected` überschreibt nichts; `failed` nach `connected` wird ignoriert; `end_reason` wird nach `connected_at` nicht mehr gesetzt. Test: Task 1.
3. Tracker-DB-Fehler (Spalte/Tabelle fehlt) bricht weder Mint noch Join noch Confirm. Test: Task 1 + Task 3.
4. Teardown innerhalb der 3-s-Typ-Wartezeit nach erstem Bild → `connected` mit `unknown` wird **vor** dem Schließen der WSS gesendet. Test: Task 5.
5. Zeilen von vor der Migration und noch laufende Sitzungen verfälschen den Funnel nicht. Test: Task 4.

---

### Task 1: Migration + `CodeOutcomeTracker` (Schreibseite)

**Files:**
- Create: `backend/migrations/0017_code_outcome.sql`
- Create: `backend/src/tracking/code_outcome.ts`
- Modify: `backend/src/tracking/code_events.ts` (`recordCodeCreated` gibt die Row-ID zurück)
- Modify: `docs/superpowers/specs/2026-12-11-adhoc-connection-outcome-design.md` (Satz „`end_reason` wird nur … einmal“ → „last wins“, s. Planabweichung)
- Test: `backend/tests/code_outcome.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type MediaConnectionType = "p2p" | "relay" | "unknown";
  export type MediaFailureReason = "timeout" | "ice-failed" | "ice-disconnected" | "cancelled" | "error";
  export interface CodeOutcomeSink {
    created(session: Session): void;
    joined(session: Session, rejoin: boolean): void;
    confirmed(session: Session): void;
    declined(session: Session): void;
    viewerLeft(session: Session, wasConfirmed: boolean): void;
    sharerLeft(session: Session): void;      // nur aufrufen, wenn ein Viewer dran war
    expired(session: Session): void;         // Ablauf-Drop mit wartendem Viewer
    mediaConnected(session: Session, type: MediaConnectionType): void;
    mediaFailed(session: Session, reason: MediaFailureReason): void;
    ended(session: Session): void;
  }
  export const NOOP_CODE_OUTCOMES: CodeOutcomeSink;
  export class CodeOutcomeTracker implements CodeOutcomeSink {
    constructor(db: Db, now?: () => number);
  }
  export function isMediaConnectionType(v: unknown): v is MediaConnectionType;
  export function isMediaFailureReason(v: unknown): v is MediaFailureReason;
  ```
  `recordCodeCreated(db, createdAt): number | null` (Row-ID, `null` bei geschlucktem Fehler).

- [ ] **Step 1: Migration schreiben** — `ALTER TABLE code_events ADD COLUMN` für: `joined_at INTEGER`, `confirmed_at INTEGER`, `connected_at INTEGER`, `connection_type TEXT`, `media_failure TEXT`, `end_reason TEXT`, `rejoins INTEGER NOT NULL DEFAULT 0`, `last_viewer_left_at INTEGER`, `ended_at INTEGER`. Kein Backfill.

- [ ] **Step 2: Failing tests** in `code_outcome.test.ts` (echte DB: `openDb(":memory:")` + `applyMigrations(db, defaultMigrationsDir())`, `Session`-Objekte von Hand gebaut, `now` als Zähler-Stub). Hilfsfunktion `row(db)` liest die einzige Zeile.
  - `created` legt Zeile an; `joined(s,false)` setzt `joined_at`; zweites `joined(s,true)` lässt `joined_at` stehen und erhöht `rejoins` auf 1.
  - `confirmed` zweimal → `confirmed_at` = erster Zeitstempel.
  - `mediaConnected(s,"relay")` dann `mediaConnected(s,"p2p")` → `connection_type = "relay"`, `connected_at` = erster.
  - `mediaConnected` dann `mediaFailed(s,"timeout")` → `media_failure` NULL.
  - `mediaFailed(s,"timeout")` dann `mediaFailed(s,"error")` → `"timeout"`.
  - `viewerLeft(s,false)` → `end_reason = "viewer-left"`; danach `sharerLeft(s)` → `"sharer-left"` (last wins).
  - Nach `mediaConnected`: `viewerLeft(s,true)` → `last_viewer_left_at` gesetzt, `end_reason` NULL.
  - Nach `mediaFailed`: `sharerLeft` → `end_reason` NULL.
  - `declined` → `"declined"`; `expired` → `"expired"`; `ended` zweimal → `ended_at` = erster.
  - Unbekannte Session (nie `created`) → alle Methoden no-op, kein Throw.
  - DB-Fehler: `db.exec("DROP TABLE code_events")`, dann jede Methode → kein Throw.
  - `isMediaConnectionType("p2p")` true, `("tcp")` false; `isMediaFailureReason("cancelled")` true, `("x")` false.

- [ ] **Step 3: Run** `cd backend && npx vitest run tests/code_outcome.test.ts` → FAIL (Modul fehlt).

- [ ] **Step 4: Implementieren.** `WeakMap<Session, number>` Session→Row-ID. Jedes Update ist ein `UPDATE code_events SET … WHERE id = ?` mit Bedingung im SQL: „erste“ Felder `AND <col> IS NULL`; `end_reason` `AND connected_at IS NULL AND media_failure IS NULL`; `media_failure` `AND connected_at IS NULL AND media_failure IS NULL`. Jede Methode in `try/catch` ohne Rethrow (gleiches Muster und Begründung wie `recordCodeCreated`). `created` ruft `recordCodeCreated`.

- [ ] **Step 5: Run** Test + `tests/code_events.test.ts` → PASS.

- [ ] **Step 6: Commit** `feat(backend): track ad-hoc code outcome in code_events`

### Task 2: `SessionStore`-Observer

**Files:**
- Modify: `backend/src/codes.ts`
- Test: `backend/tests/codes.test.ts`

**Interfaces:**
- Consumes: —
- Produces: `StoreConfig.onCodeCreated?: (session: Session) => void` (bisher ohne Argument); `SessionStore.setOnSessionRemoved(listener: (session: Session) => void): void` — Slot wie `setOnExpiredDrop`, gerufen aus `dropSession` (also für `removeBySharer`, Lazy-Expiry und Sweep).

- [ ] **Step 1: Failing tests:** `onCodeCreated` bekommt die neue Session (`toHaveBeenCalledWith(session)`); `setOnSessionRemoved`-Listener feuert genau einmal bei `removeBySharer`, beim Sweep eines abgelaufenen Codes und beim Lazy-Drop in `getJoinableSession`; feuert nicht bei `detachViewer`.
- [ ] **Step 2: Run** `npx vitest run tests/codes.test.ts` → FAIL.
- [ ] **Step 3: Implementieren**; bestehender Aufrufer in `server.ts` (`onCodeCreated: () => …`) kompiliert weiter, bis Task 3 ihn umstellt.
- [ ] **Step 4: Run** → PASS; `npm run typecheck` grün.
- [ ] **Step 5: Commit** `feat(backend): session store reports creation and removal`

### Task 3: Signaling-Verdrahtung + `media-report`-Frame

**Files:**
- Modify: `backend/src/protocol.ts` (`MediaReport` in `IncomingMessage`; `PeerConfirmed` += `mediaReport?: true`)
- Modify: `backend/src/signaling.ts`
- Modify: `backend/src/server.ts` (Tracker bauen, an Store + Signaling hängen)
- Modify: `docs/protocol.md`
- Test: `backend/tests/signaling-outcome.test.ts` (neu)

**Interfaces:**
- Consumes: `CodeOutcomeSink`, `NOOP_CODE_OUTCOMES`, `isMediaConnectionType`, `isMediaFailureReason` (Task 1); `setOnSessionRemoved`, `onCodeCreated(session)` (Task 2).
- Produces (Wire):
  ```ts
  export type MediaReport =
    | { type: "media-report"; result: "connected"; connectionType: "p2p" | "relay" | "unknown" }
    | { type: "media-report"; result: "failed"; reason: "timeout" | "ice-failed" | "ice-disconnected" | "cancelled" | "error" };
  export type PeerConfirmed = { type: "peer-confirmed"; turnToken?: string; mediaReport?: true };
  ```
  `registerSignaling(..., socketLimits, outcomes: CodeOutcomeSink = NOOP_CODE_OUTCOMES)` — neuer letzter Positionsparameter.

- [ ] **Step 1: Failing tests** (eigene Fastify-App wie die Blöcke in `signaling.test.ts` ab Zeile ~648: `SessionStore` + `registerSignaling(…, outcomes)` mit echter `:memory:`-DB und `CodeOutcomeTracker`; Server-Store-Verdrahtung `onCodeCreated: s => tracker.created(s)` und `setOnSessionRemoved(s => tracker.ended(s))` im Test nachbauen; Warten mit `support/ws-watch.ts`, keine Sleeps):
  - Voller Weg: register → join → confirm(accepted) → Viewer bekommt `peer-confirmed` mit `mediaReport: true` → Viewer sendet `{type:"media-report",result:"connected",connectionType:"p2p"}` → Zeile hat `joined_at`, `confirmed_at`, `connected_at`, `connection_type "p2p"`; Viewer schließt → `last_viewer_left_at`; Sharer schließt → `ended_at`.
  - Decline → `end_reason "declined"`, `ended_at` gesetzt.
  - Viewer schließt vor Confirm → `"viewer-left"`; Sharer schließt bei wartendem Viewer → `"sharer-left"`; Code läuft mit wartendem Viewer ab → `"expired"`.
  - Rejoin: bestätigter Viewer schließt, neuer Viewer joint innerhalb Grace → `rejoins = 1`.
  - Verworfen ohne `error`-Frame und ohne Close (per `watchFrames` „nichts kam an“ + Socket noch OPEN): `media-report` vor Confirm; vom Sharer; mit `connectionType:"tcp"`; mit `result:"bogus"`. Zeile unverändert.
  - Tracker-Defekt: `code_events` gedroppt → voller Weg bis `peer-confirmed` funktioniert weiter.
- [ ] **Step 2: Run** `npx vitest run tests/signaling-outcome.test.ts` → FAIL.
- [ ] **Step 3: Implementieren** in `signaling.ts` (Ad-hoc-Zweig): vor `store.attachViewer` `rejoin = session.reconnectUntil !== null` merken → `outcomes.joined`; nach `markConfirmed` → `outcomes.confirmed` und `peer-confirmed` mit `mediaReport: true` (nur Ad-hoc); Decline-Zweig → `outcomes.declined`; Close-Handler Sharer mit Viewer → `outcomes.sharerLeft`, Viewer → `outcomes.viewerLeft(found, wasConfirmed)`; `setOnExpiredDrop`-Callback mit Viewer → `outcomes.expired`. Neuer Zweig `media-report` für `role === "viewer"`: Session via `store.findByPeer`, verlangt `found.viewer === peer && found.confirmed`, validiert mit den Guards, sonst `return` ohne Antwort. `server.ts`: `const outcomes = new CodeOutcomeTracker(db)`; `onCodeCreated: (s) => { outcomes.created(s); void matomo.trackCodeCreated(); }` (ersetzt den direkten `recordCodeCreated`-Aufruf); `store.setOnSessionRemoved((s) => outcomes.ended(s))`; `outcomes` als letzter Parameter an `registerSignaling`.
- [ ] **Step 4: `docs/protocol.md`:** `media-report` (Viewer → Server, nur Ad-hoc, nur bei `mediaReport: true`, advisory, still verworfen) und `mediaReport` auf `peer-confirmed` ergänzen.
- [ ] **Step 5: Run** neue Datei + `tests/signaling.test.ts` + `tests/signaling-hardening.test.ts` + `npm run typecheck` → PASS. (Snapshot in `tests/__snapshots__` prüfen, falls er `peer-confirmed` enthält.)
- [ ] **Step 6: Commit** `feat(signaling): record ad-hoc stages and accept viewer media-report`

### Task 4: Funnel-Query + Admin-API

**Files:**
- Create: `backend/src/tracking/code_outcome_stats.ts`
- Modify: `backend/src/admin/stats.ts` (Antwort `{ ...queryCodeStats(), outcomes: queryCodeOutcomes() }`)
- Modify: `dashboard/src/api.ts` (`AdminCodeStats.outcomes` mit identischen Typen)
- Test: `backend/tests/code_outcome_stats.test.ts`, Erweiterung `backend/tests/admin-stats.test.ts` (Feld vorhanden)

**Interfaces:**
- Consumes: Spalten aus Task 1.
- Produces:
  ```ts
  export interface CodeOutcomeWindow {
    attempts: number;            // ausgewertete Zeilen
    joined: number; confirmed: number; connected: number;
    p2p: number; relay: number; unknownType: number;
    failed: number;
    failedBy: Partial<Record<"timeout"|"ice-failed"|"ice-disconnected"|"cancelled"|"error"|"viewer-left"|"sharer-left", number>>;
    confirmedUnknown: number; declined: number;
    abandonedBy: Partial<Record<"viewer-left"|"sharer-left"|"expired"|"unknown", number>>;
    unused: number;
    rejoins: number;
    medianTimeToMediaMs: number | null;   // connected_at − confirmed_at
    medianDurationS: number | null;       // last_viewer_left_at − connected_at, nur Zeilen mit beiden
  }
  export interface CodeOutcomes {
    since: number | null;   // applied_at der Migration 0017 (ms), null wenn nicht gefunden
    last7d: CodeOutcomeWindow;
    last30d: CodeOutcomeWindow;
    perDay: Array<{ day: string; connected: number; failed: number; confirmedUnknown: number; other: number }>; // 30 d, neuester zuerst
  }
  export function queryCodeOutcomes(db: Db, now: number): CodeOutcomes;
  ```
  Stufen-Zuordnung pro Zeile (erste passende gewinnt): `connected_at` → connected; `confirmed_at` und (`media_failure` oder `end_reason` ∈ {viewer-left, sharer-left}) → failed (Grund = `media_failure ?? end_reason`); `confirmed_at` → confirmedUnknown; `end_reason = "declined"` → declined; `joined_at` → abandoned (Grund = `end_reason ?? "unknown"`); sonst unused.
  Ausgewertet werden nur Zeilen mit `created_at >= since` und (`ended_at` gesetzt **oder** `created_at < now − 24 h`). Median in TS über die geladenen Werte (Fenster ≤ 30 d, klein).

- [ ] **Step 1: Failing tests:** je Stufe eine Zeile per direktem `INSERT` → richtige Zähler in `last7d`; Zeile vor `since` zählt nicht; Zeile ohne `ended_at`, jünger 24 h zählt nicht, älter zählt; Zeile 10 Tage alt nur in `last30d`; Median aus 3 Werten; `medianDurationS` null ohne `last_viewer_left_at`; `perDay` gruppiert nach UTC-Tag; `admin-stats.test.ts`: `GET /api/admin/stats/codes` enthält `outcomes.last7d.attempts`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implementieren.** **Step 4: Run** + `npm run typecheck` (Backend) + `cd dashboard && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(admin): ad-hoc connection funnel in code stats`

### Task 5: Viewer meldet Medien-Ergebnis

**Files:**
- Create: `viewer/src/media-report.ts`
- Modify: `viewer/src/protocol.ts` (`MediaReport`, `PeerConfirmed.mediaReport?: true` — gleiche Shapes wie Task 3)
- Modify: `viewer/src/signaling-client.ts` (`join()` resolved `{ turnToken, mediaReport: boolean }`; `sendMediaReport(report: MediaReport): void`)
- Modify: `viewer/src/ui.ts`
- Test: `viewer/tests/media-report.test.ts`, `viewer/tests/signaling-client.test.ts`, `viewer/tests/ui-media-report.test.ts` (Harness wie `ui-connect-timeout.test.ts`)

**Interfaces:**
- Consumes: Wire-Shapes aus Task 3.
- Produces:
  ```ts
  export const CONNECTION_TYPE_WAIT_MS = 3_000;
  export interface MediaReporter {
    enable(): void;                                  // bei peer-confirmed mit mediaReport
    firstFrame(): void;
    connectionType(type: "p2p" | "relay"): void;
    failed(reason: "timeout" | "ice-failed" | "ice-disconnected" | "cancelled" | "error"): void;
    flush(): void;                                   // vor signaling.close() in teardown
  }
  export function createMediaReporter(
    send: (r: MediaReport) => void,
    opts?: { setTimeoutFn?: typeof setTimeout; clearTimeoutFn?: typeof clearTimeout },
  ): MediaReporter;
  ```
  Verhalten: nichts senden, solange nicht `enable()`. Höchstens **ein** Report pro Reporter. `firstFrame` mit bekanntem Typ → sofort `connected`; ohne → Timer `CONNECTION_TYPE_WAIT_MS`, dann `unknown`; Typ trifft vorher ein → sofort mit Typ. `failed` nach `firstFrame` → nichts. `flush` sendet ausstehendes `connected/unknown` sofort, sonst nichts. `send`-Fehler (WS zu) werden geschluckt.

- [ ] **Step 1: Failing tests** `media-report.test.ts` (Fake-Timer): nicht aktiviert → keine Sends; Typ vor Frame → ein `connected/p2p`; Frame dann Typ nach 1 s → `connected/relay`; Frame ohne Typ, 3 s → `connected/unknown`; Frame, 1 s, `flush()` → `connected/unknown` sofort, kein zweiter Send nach Timer; `failed("timeout")` → ein Report; `failed` zweimal → einer; `firstFrame` dann `failed` → nur `connected`; werfendes `send` → kein Throw.
- [ ] **Step 2: Failing test** `signaling-client.test.ts`: `peer-confirmed` mit `mediaReport: true` → `join()` resolved `mediaReport: true`; ohne Feld → `false`; `sendMediaReport` schreibt `{"type":"media-report",…}`.
- [ ] **Step 3: Run** `cd viewer && npx vitest run tests/media-report.test.ts tests/signaling-client.test.ts` → FAIL. **Implementieren.** → PASS.
- [ ] **Step 4: Failing tests** `ui-media-report.test.ts` (gemockter Signaling/Peer wie bestehende UI-Tests): (a) Confirm mit `mediaReport:true`, Media-Timeout feuert → `media-report failed/timeout` gesendet **vor** `close()`; (b) Abbrechen nach Confirm → `cancelled`; (c) ICE `failed` vor erstem Frame → `ice-failed`; (d) ICE `disconnected` bis Grace-Ende → `ice-disconnected`; (e) erster Frame, Typ `p2p` → `connected/p2p`; (f) `peer-confirmed` ohne `mediaReport` → nie ein `media-report`; (g) Unattended-Weg (`needs-password`) mit `mediaReport` fehlt → nichts; (h) erster Frame, Teardown nach 1 s → `connected/unknown` vor `close()`.
- [ ] **Step 5: Implementieren in `ui.ts`:** pro Verbindungsversuch in `doConnect` einen Reporter mit `send = r => signaling?.sendMediaReport(r)`; `join().then` → bei `mediaReport` `reporter.enable()`; First-Frame-Callback → `firstFrame()`; `peer.onConnectionType` → `connectionType()`; `armConnectTimeout`-Callback, wenn `confirmed` → `failed("timeout")`; `peer.onIceState` bei `failed` → `failed("ice-failed")`; `createIceStateHandler`-`teardown`-Callback → erst `failed("ice-disconnected")` (no-op, wenn schon gemeldet oder verbunden), dann bisheriger Teardown; Abbrechen-Button → `failed("cancelled")`; `.catch` der Join-Kette und `setRemoteDescription`-Fehler → `failed("error")`; `teardown()` ruft `reporter.flush()` vor `signaling?.close()`. Der Reporter muss nach `teardown` (Generation gewechselt) verworfen sein.
- [ ] **Step 6: Run** neue + `ui-connect-timeout`, `ui-connect-failures`, `ui-ice-grace-status`, `ice-state-handler` Tests + `npx tsc --noEmit` → PASS.
- [ ] **Step 7: Commit** `feat(viewer): report ad-hoc media outcome to the backend`

### Task 6: Dashboard-Ansicht

**Files:**
- Modify: `dashboard/src/views/admin-stats.ts`
- Test: `dashboard/tests/admin-stats.test.ts`

**Interfaces:**
- Consumes: `AdminCodeStats.outcomes: CodeOutcomes` (Task 4).

- [ ] **Step 1: Failing tests:** mit Fixture-`outcomes` rendert die Sektion „Ad-hoc-Verbindungen“ für 7 und 30 Tage: Kacheln Beigetreten / Akzeptiert / Mit Bild / Fehlgeschlagen mit Prozent zur Vorstufe; „Erfolgsquote“ = connected / confirmed (bei `confirmed = 0` → „–“); P2P/Relay-Anteil; Median Zeit bis Bild in s (eine Nachkommastelle) bzw. „–“ bei null; Fehlgründe als Liste mit deutschen Labels (`timeout` „Zeitüberschreitung“, `ice-failed` „ICE fehlgeschlagen“, `ice-disconnected` „Verbindung abgerissen“, `cancelled` „Helfer abgebrochen“, `error` „Fehler“, `viewer-left` „Helfer gegangen“, `sharer-left` „Sharer beendet“); Hinweis „Daten seit <Datum von since>“; perDay-Balken gestapelt in vier Segmenten mit Legende. `since: null` → Hinweis „noch keine Daten“.
- [ ] **Step 2: Run** `cd dashboard && npx vitest run tests/admin-stats.test.ts` → FAIL. **Step 3: Implementieren** mit Klassen/Tokens nach `docs/frontend-patterns.md` (keine eigenen Farbwerte; Guard `design-system`-Tests laufen mit). **Step 4: Run** Dashboard-Suite + `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(dashboard): show ad-hoc connection funnel`

### Task 7: Datenschutz + Projekt-Doku

**Files:**
- Modify: `viewer/public/datenschutz/index.html` (Absatz „Aggregierte Backend-Zählung“) und EN-Pendant (`viewer/public/en/privacy/` o. ä. — Pfad per `grep -rl code_events viewer/public`)
- Modify: `CLAUDE.md` (Entry-Points: `tracking/code_outcome.ts`, `tracking/code_outcome_stats.ts`, Viewer `media-report.ts`)
- Test: `viewer/tests/datenschutz-content.test.ts`

- [ ] **Step 1: Failing test:** DE-Seite nennt im `code_events`-Absatz, dass zusätzlich gespeichert wird, ob und wie (direkt/über Relay) die Verbindung zustande kam und wie lange sie dauerte — weiterhin ohne Code-Wert, IP, User-ID; EN entsprechend.
- [ ] **Step 2: Run** → FAIL. **Step 3: Texte ändern** (kein inline `<style>`; kein JSON-LD berührt, also kein `csp:sync`). **Step 4: Run** `npx vitest run tests/datenschutz-content.test.ts tests/marketing-seo.test.ts` → PASS.
- [ ] **Step 5: Commit** `docs(privacy): disclose anonymous connection outcome in code statistics`

### Task 8: Volle Gate + Smoke

- [ ] **Step 1:** Repo nach testbox rsyncen, volle Suiten via `tb-run`: backend (`npm test`, `npm run typecheck`), viewer, dashboard, `bash ops/tests/run-all.sh`. Erwartet: alle grün, Zahlen ≥ Baseline (backend 945, viewer 1240, dashboard 296) plus neue Tests.
- [ ] **Step 2: Manueller Smoke** lokal (Backend `AUFFI_DB_PATH=:memory:` nicht nutzbar zum Nachsehen → Datei-DB im Scratchpad, `RATE_LIMIT_MAX=1000`, Viewer `VITE_BACKEND_WS` s. Memo „Auffi local E2E setup“): Sharer-Code minten (z. B. über bestehendes wrtc-Mock-Skript in `scripts/`), Viewer verbinden → Zeile in `code_events` mit `connected_at`/`connection_type`; Abbrechen-Fall → `media_failure = cancelled`; Admin-Dashboard zeigt Sektion.
- [ ] **Step 3:** Aufräumen auf testbox (Prozesse, `node_modules` nach Bedarf), `tb-status` prüfen.
