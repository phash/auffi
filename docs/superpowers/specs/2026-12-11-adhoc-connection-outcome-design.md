# Ad-hoc-Verbindungsergebnis messen — Design

- **Datum:** 2026-12-11
- **Status:** Entwurf (Builder-Check eingearbeitet)
- **Ansatz:** B (Server-Stufen + Viewer meldet Medien-Ergebnis), vom Nutzer gewählt 2026-12-11

## Ziel und Warum

Heute speichert `code_events` pro ausgegebenem Ad-hoc-Code nur einen Zeitstempel. Wir wissen, dass Codes ausgegeben werden (~5/Tag, Dez 2026), aber nicht, ob daraus eine funktionierende Verbindung wird. Der wichtigste Fehlerfall — Sharer akzeptiert, aber es kommt nie ein Bild (ICE scheitert, Firewall, kein TURN) — ist unsichtbar, bis sich jemand beschwert. Das widerspricht Produktziel 2 „Verlässliche Verbindung“.

Erfolg: Im Admin-Dashboard sieht man pro Tag und für 7/30 Tage den Funnel *ausgegeben → beigetreten → akzeptiert → verbunden*, den P2P/Relay-Anteil und die Fehlerquote mit Grund. Ein Anstieg von „akzeptiert, aber kein Bild“ fällt auf, ohne dass ein Nutzer meldet.

## Ziele

1. Pro Ad-hoc-Code die erreichte Stufe, den Verbindungstyp (p2p/relay), Zeit bis zum ersten Bild, Sitzungsdauer, Anzahl Reconnects und ggf. Fehlergrund speichern — in der bestehenden Zeile von `code_events`.
2. Der Viewer meldet das Medien-Ergebnis (erstes Bild + Typ, oder Fehlschlag + Grund) über die bestehende Signaling-WSS.
3. Admin-Dashboard zeigt Funnel, P2P/Relay-Anteil und Fehlerquote.
4. Datenschutzerklärung (DE+EN) beschreibt die erweiterte Zählung.

## Nicht-Ziele

- Unattended-Sitzungen: haben `connection_log` (gh #109), bleiben unverändert.
- Sharer-Änderungen / Sharer-Release.
- Weiterleitung an Matomo. Die eigene DB ist die Quelle.
- Qualitätsmetriken während der Sitzung (fps, Bitrate, Paketverlust).
- Ein öffentlich sichtbarer Status oder Alerting (kann später auf den Daten aufbauen).

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Irgendein Personenbezug: kein Code-Wert, keine IP (auch nicht gekürzt), kein User-Agent, kein Land, keine Geräte-/Viewer-Kennung in der Zeile.
- Telemetrie, die den Verbindungsaufbau stört: ein Fehler beim Schreiben oder ein kaputter Report-Frame darf weder den Mint, noch den Join, noch den Stream beeinflussen. Wie bei `recordCodeCreated`: leise schlucken.
- Ein Report-Frame, der dem Viewer Rechte gibt oder Server-Zustand steuert. Er ist rein beratend (vgl. Memo v0.6.7: „A client frame can never own a lifetime the server owns“).

## Rahmenbedingungen

- TDD, ≥ 70 % Coverage für neuen Code, keine gemockte DB (echtes better-sqlite3, `:memory:` wie die bestehenden Tests).
- Schemaänderung über eine neue Migration `backend/migrations/0017_…`.
- Retention unverändert 365 Tage über `purge.ts` (die Zeile wird als Ganzes gelöscht).
- Wire-Format in `docs/protocol.md`; REST-Antwort von `/api/admin/stats/codes` in Backend und `dashboard/src/api.ts` im selben Commit ändern.
- Alte Viewer-Tabs (vor dem Deploy geladen) senden keinen Report — die Zeile endet dann bei „akzeptiert, ohne Meldung“. Das ist akzeptiert und im Dashboard als eigene Kategorie sichtbar.

## Ansätze

- **A — nur Server:** Stufen bis „akzeptiert“ und Dauer. Kein Client-Change. Verworfen: der interessante Fehler (kein Bild nach Akzeptieren) bleibt unsichtbar.
- **B — Server + Viewer meldet (gewählt):** wie A, plus Viewer-Frame mit Medien-Ergebnis. Viewer wird zusammen mit dem Backend deployt → Daten ab Deploy-Tag.
- **C — Server + Sharer meldet:** Sharer-Release nötig, alte Installationen melden nie; vollständige Daten erst nach Monaten. Verworfen.

## Design

### Datenmodell (Migration, Spalten auf `code_events`, alle nullable)

| Spalte | Typ | Quelle | Bedeutung |
|---|---|---|---|
| `joined_at` | INTEGER ms | Server | erster Viewer-Join auf diesen Code |
| `confirmed_at` | INTEGER ms | Server | erstes Akzeptieren des Sharers |
| `connected_at` | INTEGER ms | Server, bei Eingang des Viewer-Reports `connected` | erstes Bild |
| `connection_type` | TEXT `p2p`/`relay`/`unknown` | Viewer | aus dem ersten `connected`-Report |
| `media_failure` | TEXT | Viewer | `timeout`, `ice-failed`, `ice-disconnected`, `cancelled`, `error` — nur wenn nie verbunden |
| `end_reason` | TEXT | Server | letzter Grund, warum der Versuch ohne Bild endete: `declined`, `viewer-left`, `sharer-left`, `expired` (s. u.) |
| `rejoins` | INTEGER default 0 | Server | Joins, während `reconnectUntil` gesetzt war (Wiederbeitritt in der Grace; Server kann „derselbe Helfer“ nicht von „neuer Helfer“ unterscheiden — als Wiederbeitritte beschriften, nicht als „Reconnects desselben Helfers“) |
| `last_viewer_left_at` | INTEGER ms | Server | letztes Trennen eines **bestätigten** Viewers; Basis der Sitzungsdauer |
| `ended_at` | INTEGER ms | Server | Sitzung hat den SessionStore verlassen (jeder Pfad) |

`end_reason` wird nur gesetzt, solange weder `connected_at` noch `media_failure` gesetzt ist; der jeweils letzte Grund gewinnt (sonst bliebe nach „Helfer 1 geht, Helfer 2 wird akzeptiert, Sharer bricht ab“ fälschlich `viewer-left` stehen):
- `declined`: Sharer lehnt ab.
- `viewer-left`: Viewer-Socket schließt, ohne dass ein Bild gemeldet wurde (vor oder nach dem Akzeptieren — der Tab-Schließen-Fall, den der Viewer selbst nicht melden kann).
- `sharer-left`: Sharer-Socket schließt, während ein Viewer da ist und kein Bild gemeldet wurde (z. B. Wayland-Portal abgebrochen, App beendet).
- `expired`: Ablauf-Drop mit wartendem Viewer.

Abgeleitete Stufe (nur in der Query, nicht gespeichert), Priorität von oben:
`connected` (connected_at) → `failed` (confirmed_at und `media_failure` oder `end_reason` ∈ {viewer-left, sharer-left}; Grund wird mit angezeigt) → `confirmed_unknown` (confirmed_at, sonst nichts — Restkategorie, z. B. Server-Neustart; soll klein bleiben) → `declined` → `abandoned` (joined_at, nie akzeptiert; aufgeteilt nach `end_reason`: Helfer weg / Sharer weg / abgelaufen) → `unused` (nie beigetreten).

Sitzungen, die ein Backend-Neustart verliert, bekommen nie `ended_at`; sie zählen nach 24 h als beendet, fließen aber nicht in Dauer-Mediane ein. Zeilen ohne `ended_at` und jünger als 10 min + Reconnect-Fenster gelten als „läuft noch“ und zählen nicht in die Quoten.

„Erste“ Werte werden nur gesetzt, wenn die Spalte noch NULL ist (`UPDATE … WHERE id = ? AND col IS NULL`), so bleiben spätere Wiederholungen (Reconnect, zweiter Viewer nach Abbruch) folgenlos.

Zeilen von vor der Migration haben alle neuen Spalten NULL und sähen sonst wie `unused` aus. Die Funnel-Queries schließen sie aus: es zählen nur Zeilen ab dem Zeitpunkt, an dem die neue Migration angewendet wurde (Wie genau: Builder, siehe unten). Die reine Mint-Zählung (`total`, `perDay.count`) bleibt unverändert über alle Zeilen.

### Backend

- **Zuordnung Session → Zeile:** `SessionStore` bleibt wire- und DB-agnostisch. `onCodeCreated` bekommt die `Session` übergeben; ein neues Modul `backend/src/tracking/code_outcome.ts` hält `WeakMap<Session, rowId>` und bietet `created(session)`, `joined(session, isRejoin)`, `confirmed(session)`, `declined(session)`, `mediaConnected(session, type)`, `mediaFailed(session, reason)`, `ended(session)`. Alle Methoden schlucken DB-Fehler.
- **Session-Ende:** `SessionStore` bekommt einen Observer für jedes Entfernen (`dropSession`: `removeBySharer`, Ablauf, Sweep), analog zu `setOnExpiredDrop`. Der ruft `ended(session)`.
- **Signaling-Hooks** in `signaling.ts`, ad-hoc-Zweig: `attachViewer` → `joined` (Wiederbeitritt = die Session hatte `reconnectUntil` gesetzt); `confirm accepted` (nach `markConfirmed`) → `confirmed`; `confirm declined` → `end_reason declined`; Viewer-Close → `viewerLeft` (setzt `last_viewer_left_at` wenn bestätigt, sonst ggf. `end_reason viewer-left`); Sharer-Close mit Viewer → `sharer-left`; Ablauf-Drop mit Viewer → `expired`.
- **Dauer:** `last_viewer_left_at − connected_at` (ohne die Reconnect-Grace-Polsterung, die `ended_at` enthält). Zeilen ohne `last_viewer_left_at` fließen nicht in den Median.
- **Neuer Viewer-Frame** `media-report` (Viewer → Server, nur Ad-hoc, nur wenn der Viewer der aktuelle Viewer einer **bestätigten** Session ist; sonst still verwerfen, kein `error`-Frame):
  ```json
  { "type": "media-report", "result": "connected", "connectionType": "p2p" | "relay" | "unknown" }
  { "type": "media-report", "result": "failed", "reason": "timeout" | "ice-failed" | "ice-disconnected" | "cancelled" | "error" }
  ```
  Unbekannte Werte → still verwerfen. `failed` wird ignoriert, wenn `connected_at` schon gesetzt ist.
- **Fähigkeits-Flag:** Der Viewer behandelt jedes `error` nach `peer-confirmed` als fatal (`viewer/src/signaling-client.ts`). Ein Backend, das den Frame nicht kennt (Deploy-Fenster, selbst gehostetes AGPL-Backend), antwortet `unexpected message` und würde den laufenden Stream töten. Deshalb: ad-hoc-`peer-confirmed` bekommt das optionale Feld `mediaReport: true`; der Viewer sendet `media-report` **nur**, wenn es gesetzt ist. Das Per-Socket-Rate-Limit bleibt unverändert (maximal zwei Reports pro Versuch fallen neben dem ICE-Verkehr nicht ins Gewicht).
- **Admin-API:** `GET /api/admin/stats/codes` bekommt zusätzlich ein `outcomes`-Objekt: für 7 d und 30 d je Anzahl pro Stufe, `p2p`/`relay`-Anzahl, Median Zeit-bis-Bild (ms), Median Dauer verbundener Sitzungen (s), Summe Reconnects; und `perDay` pro Tag zusätzlich die Stufen-Zählung. Exakte Feldnamen: Builder, aber Backend-Literal und `dashboard/src/api.ts` gleich.

### Viewer (`viewer/src/ui.ts`, `signaling-client`)

- Bei **erstem dekodierten Frame** (der bestehende First-Frame-Callback in `setVideoStream`, gh #82) → `media-report connected` mit dem Verbindungstyp. Ist der Typ (aus `peer.onConnectionType`, einmaliges `getStats` bei ICE connected, kann `null` liefern) noch nicht bekannt, wartet der Viewer höchstens 3 s darauf und sendet sonst `unknown`. Zeit-bis-Bild misst der Server (`connected_at − confirmed_at`); die ≤ 3 s Wartezeit ist als Messfehler akzeptiert.
- **Fehlschlag** (nur nach `peer-confirmed`, vor dem ersten Bild, einmal pro Versuch, **vor** dem Teardown gesendet):
  - Media-Timeout (`CONNECT_MEDIA_TIMEOUT_MS`) → `timeout`
  - `iceConnectionState` `failed` → `ice-failed`
  - ICE-`disconnected`-Grace läuft ab (Teardown in `ice-state-handler.ts`) → `ice-disconnected`
  - Helfer klickt Abbrechen → `cancelled`
  - sonstiger Teardown-Fehler (z. B. `setRemoteDescription`) → `error`
  - Tab schließen kann der Viewer nicht melden; das erkennt der Server (`end_reason = viewer-left`). Ebenso Sharer-Abbruch (`sharer-left`).
- Nur Ad-hoc: im Unattended-Zweig (`needs-password` gesehen) wird nichts gesendet.
- Reconnect-Versuche sind eigene Verbindungsversuche; der Server ignoriert Wiederholungen über die „nur wenn NULL“-Regel.

### Dashboard (`dashboard/src/views/admin-stats.ts`)

- Neue Kachelgruppe „Ad-hoc-Verbindungen (7 Tage / 30 Tage)“: Funnel-Zahlen mit Prozent der jeweils vorigen Stufe, Erfolgsquote = verbunden / akzeptiert, P2P/Relay-Anteil, Median Zeit-bis-Bild.
- Bestehender perDay-Balken wird gestapelt nach Stufe (verbunden / fehlgeschlagen / akzeptiert ohne Meldung / Rest). Design-Tokens aus `design/tokens.css`, Konventionen aus `docs/frontend-patterns.md`.

### Doku

- `docs/protocol.md`: `media-report` inkl. „advisory, wird still verworfen“.
- Datenschutz DE (`viewer/public/datenschutz/index.html`, Absatz „Aggregierte Backend-Zählung“) und EN-Pendant: zusätzlich „ob und wie (direkt/über Relay) die Verbindung zustande kam, wie lange sie dauerte“, weiterhin ohne Code, IP, User-ID; Retention 365 Tage.
- `CLAUDE.md` Entry-Points: `tracking/code_outcome.ts` erwähnen.

## Dem Builder überlassen

- Exakte Feldnamen der Admin-API-Antwort und Aufteilung der Queries.
- Wie Zeilen von vor der Migration im Funnel ausgeschlossen werden (z. B. Startzeitpunkt aus `schema_migrations.applied_at` der neuen Migration).
- Ob der Session-Removal-Observer eine Liste oder ein Slot ist (heute ist `setOnExpiredDrop` ein Slot).
- Wie das Outcome-Modul in `registerSignaling` gelangt (neue Abhängigkeit vs. Store-Observer). Vorgabe nur: `SessionStore` bleibt DB-frei; DB-Zugriff ausschließlich im Outcome-Modul.
- Visuelle Details der Kacheln im Rahmen des Design-Systems.
