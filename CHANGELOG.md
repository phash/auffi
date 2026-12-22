# Changelog

Alle nennenswerten Änderungen an Auffi werden in dieser Datei dokumentiert.

Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/) und das
Projekt nutzt [Semantic Versioning](https://semver.org/lang/de/).

## [Unreleased]

## [0.8.4] — 2026-12-22

Neue Optik für App, Website und Dashboard. An Verbindung und Protokoll ändert
sich nichts.

### Geändert

- **Sharer:** der Code ist deutlich größer, „Kopieren“, „Neuer Code“ und die
  Restzeit stehen direkt darunter, die Anleitung ist kürzer. Die Option für den
  großen Code wächst entsprechend mit.
- **Website:** linksbündige Startseite mit großem Code-Feld und einer
  Illustration mit drei Schritten; ältere Meldungen und Versionshinweise sind
  eingeklappt.
- **Dashboard:** schmale Formulare mit gleichmäßigen Abständen.
- Linienraster, Leuchteffekte, Verläufe und Beschriftungen in Großbuchstaben
  sind überall entfallen.

### Behoben

- Der Footer verdeckte auf schmalen Bildschirmen Inhalt; er steht jetzt am
  Seitenende.
- „Einloggen“ war unter 380 px Breite ein leerer Knopf.
- Die 404-Seite lief seitlich über.

## [0.8.3] — 2026-12-20

Wartungsversion: Sicherheits- und Patch-Updates. An Verbindung und Protokoll
ändert sich nichts.

### Geändert

- **TLS im Sharer:** rustls nutzt jetzt den aws-lc-rs-Provider statt ring
  (rustls 0.23.48 hat ring als veraltet markiert). Die REST- und WSS-Verbindungen
  der App bieten damit zuerst den hybriden Post-Quanten-Schlüsselaustausch
  X25519MLKEM768 an. WebRTC (DTLS-SRTP) bleibt unverändert.
- **Bibliotheken:** rustls 0.23.49, tauri-build 2.8.1, argon2 0.45.3, tsx,
  jsdom 31.3, Node 22.24 / Alpine 3.25 im Backend-Image, nginx 1.30.8 und
  coturn 4.19.2 (Dependabot #168, #169, #176, #177, #178).
- **Website:** SyncVault im Footer verlinkt.

## [0.8.2] — 2026-12-12

0.8.1 erschien am selben Tag nur als Vorabversion und wurde zurückgezogen:
ihr „Problem melden“-Dialog im Sharer konnte nicht senden. 0.8.2 enthält
alles aus 0.8.1 plus diese Korrektur.

„Problem melden“ im Sharer und aktualisierte Bibliotheken. An Verbindung,
Protokoll und Sicherheit ändert sich nichts.

### Geändert

- **Problem melden:** Website, Viewer, Dashboard und Sharer melden Fehler und
  Feedback ohne Konto über das Backend an das MRD-Meldesystem (`mrd-report-1`),
  mit Vorschau, bereinigtem Kontext und „als Datei speichern“, wenn das Senden
  scheitert. Der alte Feedback-Eingang im Dashboard entfällt.
- **Sharer ≤ 0.8.0:** Der alte Feedback-Knopf in der App (Unbeaufsichtigter
  Zugriff) bekommt vom Backend 404, weil `/api/feedback` entfällt. 0.8.2 bringt
  den neuen Dialog.
- **Bibliotheken:** Tauri 2.13, webrtc-rs 0.21.3, Fastify 5.12.9, Vite 8.4 und
  weitere Patch-Updates; `cookie` (Cargo) und `cross-spawn` (npm) auf die
  gepatchten Versionen der offenen Dependabot-Hinweise.

### Behoben

- **Problem melden** schlug in Safari < 16 und Chrome < 103 immer fehl
  (`AbortSignal.timeout` fehlt dort); ein nach den Headern hängender Body hält
  den Dialog nicht mehr unbegrenzt im Zustand „Wird gesendet …“.
- **Dashboard:** Der „Problem melden“-Knopf erschien im gebauten Dashboard nie,
  weil das Modul-Bundle vor dem Dialog-Skript lief.
- **Sharer:** Der „Problem melden“-Dialog bekam im gebauten Sharer den
  Tauri-Transport nicht (Ladereihenfolge) und fragte die eigene Webview-Adresse
  an; jede Vorschau schlug fehl.
- **Sharer:** Senden mit Screenshot hat jetzt 60 s statt 20 s; auf langsamen
  Uplinks brach es vorher ab, obwohl die Meldung ankommen konnte.

## [0.8.0] — 2026-11-20

Neues Aussehen für Website, Viewer, Dashboard und Sharer („Dark Engineering“)
und ein neues App-Icon. An Verbindung, Protokoll und Sicherheit ändert sich
nichts.

### Geändert

- **Design:** Alle Oberflächen beziehen Farben, Schriften und Radien aus einer
  gemeinsamen Datei `design/tokens.css`; hell und dunkel folgen der
  Systemeinstellung, dunkel ist der Grundzustand. Schrift Manrope
  (selbst gehostet), Codes weiter in Plex Mono.
- **Startseite:** Einstiegskasten mit Code-Eingabe („Ich helfe“) und
  Sharer-Download für Windows und Linux („Ich brauche Hilfe“) direkt unter der
  Überschrift; Ablaufgrafik, „Warum Auffi“-Kacheln.
- **Icon:** Neues App-Icon (grüner Monitor im Matrix-Stil) für Sharer, Tray
  und Website.
- **Spenden:** Buy me a coffee und PayPal in Topbar, Footer, auf der
  Startseite und im Info-Tab des Sharers.
- **Build:** Die Sharer-Pakete entstehen auf dem Testrechner
  (`ops/sharer-build-linux.sh`, `ops/sharer-build-windows.sh`) statt in
  GitHub Actions.

## [0.7.6] — 2026-11-17

Performance- und Sicherheits-Release. Unter Linux (X11) überträgt der Sharer
jetzt bis zu 60 Bilder pro Sekunde statt höchstens 30.

### Geändert

- **Sharer (Linux, X11):** Bildaufnahme über MIT-SHM mit festem
  60-fps-Takt statt einer 33-ms-Pause nach jedem Bild; ohne MIT-SHM fällt
  sie auf den bisherigen Weg zurück. Gemessen auf einem i5-9400: 60 fps bei
  1080p und 1440p, im Viewer 57,9 fps dekodiert.
- **Sharer:** Die Umrechnung BGRA → I420 läuft parallel und mit
  wiederverwendetem Puffer (1080p: 7,3 → 1,3 ms pro Bild); die Farbanteile
  werden über 2×2 Pixel gemittelt.
- **Sharer:** Bitrate-Obergrenze 2,5 → 5 Mbit/s, Keyframe-Abstand
  300 → 600 Bilder (bei 60 fps weiter etwa 10 s). Der Regler geht nur auf
  verlustarmen Leitungen so hoch.
- **Sharer (Windows, GDI-Fallback):** bleibt bei 30 fps, hält den Takt aber
  jetzt ohne Drift.
- coturn 4.19.0, igd-next 0.18, jsdom 31.

### Sicherheit

- **Unbeaufsichtigter Zugriff:** Relay-Zugangsdaten nach der Bestätigung
  bekommt nur noch der Viewer, dessen Passwort geprüft wurde. Das Backend
  schickt ihm im `peer-confirmed` ein zufälliges `turnToken`, das
  `/turn-credentials` verlangt (gh #152). Ein Browser mit altem,
  gecachtem Viewer bekommt beim unbeaufsichtigten Zugriff kein Relay mehr,
  bis er die Seite neu lädt.

### Behoben

- **Sharer:** Scheitert der Aufbau nach dem Anlegen der PeerConnection,
  wird die halbfertige Verbindung geschlossen (gh #154).
- **coturn-Zertifikat:** Der Sidecar kopiert Zertifikat und Schlüssel erst,
  wenn Caddy beide fertig geschrieben hat (gh #153).

## [0.7.5] — 2026-11-17

Linux-Paket-Release. Das .deb startete bis 0.7.4 nur dort, wo dieselbe
libvpx-Version installiert ist wie auf dem Build-Rechner (Ubuntu 24.04,
Debian 13) — auf Ubuntu 26.04 brach der Start mit
`libvpx.so.9: cannot open shared object file` ab.

### Behoben

- **Sharer (Linux):** libvpx ist jetzt fest eingebaut statt dynamisch
  gelinkt. Das .deb startet damit auch auf Ubuntu 26.04. Die CI bricht den
  Build ab, falls die Binary libvpx wieder dynamisch lädt.
- **Pakete:** .deb und .rpm deklarieren die GStreamer-Laufzeit
  (inklusive PipeWire-Plugin für die Wayland-Aufnahme) als Abhängigkeit.

### Geändert

- Download-Seite nennt die tatsächlich unterstützten Distributionen:
  Debian 13+, Ubuntu 24.04+, Fedora 42+ (glibc 2.39+). Debian 12,
  Ubuntu 22.04 und RHEL 9 waren dort genannt, liefen aber nie.
- Neues Skript `ops/sharer-distro-smoke.sh` installiert die Linux-Pakete
  in frischen Distro-Containern und prüft, dass alle Bibliotheken auflösen.

## [0.7.4] — 2026-11-17

### Sicherheit

- **Sharer:** WebRTC-Stack auf webrtc-rs 0.21 migriert; schließt
  RUSTSEC-2026-0387.
- **Unbeaufsichtigter Zugriff:** der Viewer bekommt TURN-Zugangsdaten erst,
  nachdem das Geräte-Passwort geprüft ist (#149).

### Geändert

- Sharer und Website tragen das Auffi-Zeichen als Icon statt eines
  Platzhalters.

## [0.7.3] — 2026-11-14

### Geändert

- **Startet leise:** mit Autostart öffnet sich der Sharer im Tray statt mit
  einem Fenster; ein zweiter Start holt das laufende Fenster nach vorn.
- **Sauberes Beenden:** beendet der Nutzer den Sharer oder meldet sich ab,
  erfährt der Helfer sofort, dass die Sitzung vorbei ist.

### Sicherheit

- Ein Passwort-Reset verwirft offene E-Mail-Änderungen; Relay-Zugangsdaten
  für den unbeaufsichtigten Zugriff sind pro Gerät begrenzt (#139).

### Behoben

- Klicks landen genau an der Mausposition; große Dateien werden stückweise
  gesendet; unbeaufsichtigte Sitzungen räumen nach einem Verbindungsabbruch
  richtig auf.

## [0.7.2] — 2026-10-23

Sicherheits- und Zuverlässigkeits-Release für Sharer und Server. Einzige
Produktänderung: Relay-Sitzungen haben kein Zeitlimit mehr.

**Update empfohlen:** Sharer bis 0.7.1 zeigen in Relay-Sitzungen nach
8 Minuten weiterhin den alten Hinweis „Übertragung endet in ca. 2 Minuten“
und nach 10 Minuten „Zeitlimit … erreicht“. Beendet hat die Sitzung immer der
Viewer — der aktuelle Viewer tut das nicht mehr, die Sitzung läuft also
weiter; der Hinweis ist nur veraltet.

### Geändert

- **10-Minuten-Limit für Relay-Verbindungen entfällt** (Sharer und Viewer).
  Die Anzeige „Verbindung: über Relay“ bleibt.
- Dateiübertragung im Viewer: eine Statusliste zeigt jede Übertragung
  (wartet auf Annahme / wird gesendet bzw. empfangen … % / angekommen /
  abgelehnt / fehlgeschlagen). Empfangene Dateien werden nicht mehr
  automatisch heruntergeladen, sondern per „Speichern“ gesichert — auch nach
  dem Sitzungsende.
- Statustexte im Viewer sprechen von „der anderen Seite“ statt vom „Sharer“.
- Sharer: Fehler beim Koppeln und beim Feedback erscheinen deutsch statt als
  rohe Server-Antwort; ein abgelaufener Code (Server-Close 4410) bietet
  „Neuer Code“ statt eines aussichtslosen „Neu verbinden“.
- Abhängigkeiten aktualisiert: Tauri 2.12 samt Plugins, rustls 0.23.46,
  webpki-roots 1.0.10, fastify 5.12.7, nodemailer 10.2.1, vite 8.3.5,
  coturn 4.18.0, nginx 1.30.6, Node 22.23.4, Caddy 2.11.7. Dependabot
  überwacht npm, Cargo, Docker-Images und CI-Actions; CI pinnt Rust 1.99.1
  und `windows-2025`.

### Sicherheit

- **Sharer wartet vor dem Senden einer Datei auf die Zustimmung des Helfers.**
  Bisher streamte er direkt nach dem Angebot und ignorierte eine Ablehnung;
  ein unbeantwortetes Angebot wird nach 60 s zurückgezogen.
- **Unbeaufsichtigter Zugriff:** der Sharer startet eine Sitzung nur noch,
  wenn er selbst innerhalb der letzten 30 s eine Passwortprüfung mit „ok“
  beantwortet hat; ein Heartbeat-Abbruch verwirft offene Bestätigungen.
- **Sharer öffnet Links nur noch über das Opener-Plugin mit fester
  Allow-List** (vier URLs). Das entfernte Shell-Plugin hatte die Liste nicht
  geprüft.
- Sharer: Dateinamen werden zusätzlich von Bidi-, Zero-Width- und
  C1-Steuerzeichen bereinigt (`Rechnung<U+202E>fdp.exe`); doppelte
  Transfer-IDs, übergroße Chunks und geparkte Bytes jenseits der angesagten
  Größe brechen den Empfang ab; Teil-Dateien werden beim Sitzungsende
  gelöscht; gehaltene Tasten sind begrenzt und lösen sich bei geänderter
  Belegung korrekt.
- Sharer: alle REST-Clients (Pairing, Feedback, TURN-Credentials,
  Update-Check) nutzen die zusammengeführten Vertrauensanker (OS +
  mitgelieferte Roots) wie bisher nur die WSS-Verbindung; Backend-URL ohne
  Query/Userinfo; rustls-, webpki-roots-, quinn-proto- und ctutils-Advisories
  (RUSTSEC-2026-0385) geschlossen.
- Viewer prüft empfangene Dateien auf Vollständigkeit und Größe
  (`incomplete-transfer`, `size-exceeded`) statt abgeschnittene Dateien zu
  speichern.
- **Backend:** TURN-Credentials sind pro Ad-hoc-Code budgetiert (429 danach);
  `/signal`-Sockets ohne Rolle werden nach 15 s geschlossen (4400), höchstens
  20 Sockets pro Adresse (4429); die eigenen Per-IP-Limits bündeln IPv6 je
  /64; Mail-Token (Verify, Reset, E-Mail-Wechsel) erscheinen nicht mehr in
  Request-Logs; ein Fehler in einem Signaling-Handler schließt nur diesen
  Socket (1011) statt den Prozess zu beenden; ein Gerät, das während der
  Bearer-Prüfung gelöscht oder gesperrt wird, wird nicht mehr registriert.
- Backend-Abhängigkeiten: fastify (vier High-Advisories), nodemailer
  (ReDoS, Empfänger-Validierung), vite-Dev-Server, vitest.
- **TURN-Server:** coturn 4.18.0 (22 Advisories seit 4.6.3), kein TCP-Relay,
  TLS ≥ 1.2. Erneuerte TURNS-Zertifikate werden ohne Neustart geladen — auf
  prod lief von 2026-10-09 bis 2026-10-22 ein abgelaufenes TURNS-Zertifikat.
- **Website:** CSP um `base-uri`, `form-action`, `object-src` ergänzt;
  Cross-Origin-Opener-/Resource-Policy, strengere Permissions-Policy, kein
  `Via`-Header.

### Behoben

- **Backend:** ein Helfer, dessen WLAN nach mehr als 10 Minuten Sitzung kurz
  aussetzt, kann binnen 30 s wieder beitreten (der Code-TTL sperrte ihn
  aus); Konten, die je Feedback beantwortet hatten, lassen sich löschen
  (Migration 0015); Audit-Einträge mit Feedback-Inhalt werden mit dem
  Feedback gelöscht; ein Passwort-Reset hebt die Login-Sperre auf; das
  unbeaufsichtigte `peer-joined` trägt das Land des Helfers.
- **Viewer:** ein einzelner nicht lesbarer ICE-Kandidat beendet die Sitzung
  nicht mehr; ICE-Fehler vor dem ersten Bild zeigen den Firewall-Hinweis;
  ein Datei-Angebot während aktiver Steuerung lässt keine Taste mehr auf dem
  geteilten Rechner hängen; „Abbrechen“ während des Verbindungsaufbaus
  meldet „Verbindung abgebrochen.“; Feedback-Fehler in der Seitensprache.
- **Sharer:** der ICE-Grace-Timer überlebt „Beenden“ nicht mehr; Fehler nach
  „Akzeptieren“ zeigen den passenden Text und „Neuer Code“; der Start-Resume
  wiederholt keine Ablehnungen, die ein Retry nicht beheben kann; nur noch
  ein Feedback-Button.
- **Dashboard:** abgelaufene Sitzungen führen überall zum Login (auch in der
  Feedback-Verwaltung); „Abmelden“ nur mit Sitzung; „Mehr laden“ in der
  Benutzerliste verliert bei Fehlern die geladenen Zeilen nicht mehr;
  deutsche Fehlertexte für alle Konto-Fehler.
- **Downloads:** große Installer brachen nach 15 s Übertragung ab.

## [0.7.1] — 2026-09-02

Wartungs-Release nach einer vollständigen Durchsicht des Codes (Review mit
neun parallelen Lanes, 259 Befunde verifiziert, davon 5 hoch, 45 mittel und
der Rest niedrig). Keine neuen Funktionen; Bedienung und Wire-Format bleiben
kompatibel zu 0.7.0.

### Sicherheit

- **Dateiempfang wartet auf „Annehmen“.** Der Viewer legte den Empfang schon
  beim Angebot an; ein Sharer, der ohne `file-accept` sendete, bekam seine
  Datei gespeichert, während der Dialog noch offen war. Daten vor der
  Zustimmung verwerfen den Transfer jetzt.
- **Login-Lockout wie bei `/api/me`:** fünf Fehlversuche sperren das Konto
  15 Minuten; die Antwort bleibt das generische 401 (keine
  Konto-Enumeration). Versuche werden vor argon2 gezählt und bei Erfolg
  vergeben — ein paralleler Burst kann nicht mehr Rateversuche als die
  Schwelle verifizieren. Der letzte aktive Admin kann sich nicht selbst
  löschen (409).
- Sitzungen prüfen bei jedem Request die Sperre des Kontos; ein Login, der
  mit einem Reset oder einer Sperre rennt, wird nach argon2 erneut geprüft.
  Passwort-Reset-Token werden atomar in der Transaktion verbraucht.
- Nie bestätigte, nie genutzte Konten werden nach 7 Tagen gelöscht
  (Retention-Lücke; Datenschutzerklärung aktualisiert). SMTP auf 587/25
  verlangt STARTTLS.
- Join-Versuche verbrauchen das per-IP-Budget vor dem Code-Lookup — ein
  erschöpftes Budget lässt auch einen Treffer nicht mehr durch. Rate-limitierte
  Bearer-Upgrades schließen mit 4429 statt 4401, damit ein Gerät hinter einem
  vollen NAT nicht dauerhaft als „widerrufen“ offline geht.
- Sharer: der Zugriffsdialog fokussiert „Ablehnen“; „Gerät entkoppeln“ beendet
  eine laufende Sitzung sofort und schickt dem Helfer ein `bye`; das
  Geräte-Token erscheint nicht mehr in `Debug`-Ausgaben; `pw-check-result`
  trägt eine `attemptId`, damit eine späte Antwort nicht dem nächsten Helfer
  zugeordnet wird.

### Behoben

- **Viewer:** ICE-Kandidaten, die vor der SDP-Antwort eintreffen, werden
  gepuffert statt mit „ICE-Fehler“ abzubrechen; gehaltene Tasten und
  Maustasten werden beim Fokusverlust des Fensters losgelassen; `f` schaltet
  bei aktiver Steuerung nicht mehr den lokalen Vollbild-Modus; „Steuerung
  aktivieren“ wartet auf die Datenkanäle; ein `peer-rejected`/`error` nach der
  Bestätigung wird sofort angezeigt statt nach 30 s als Firewall-Hinweis;
  Enter im Passwort-Prompt sendet keinen zweiten Versuch; parallele
  Datei-Angebote überschreiben einander nicht mehr.
- **Sharer (App):** „Neu verbinden“ war per CSS unsichtbar; der Heartbeat für
  den unbeaufsichtigten Modus startet beim App-Start; der Pause-Hotkey wird
  beim Sitzungsende wieder freigegeben; ein `bye` vor der Bestätigung schließt
  den Dialog und behält den Code; Signaling-Abbruch und ICE-Verlust räumen die
  Streaming-Buttons ab; Doppelklick auf Akzeptieren startet keinen zweiten
  Stream; Modus „unbeaufsichtigt“ lässt sich nicht ohne Pairing + Passwort
  wählen.
- **Sharer (Rust):** RTP-Zeitstempel folgen der Capture-Zeit (kein
  Bitraten-Einbruch auf statischen Bildschirmen unter REMB); der
  Datei-Kanal unterscheidet Text- und Binärframes statt am ersten Byte zu
  raten; anhaltende Encoder-Fehler beenden den Stream sichtbar; Frames mit
  abweichender Größe werden verworfen; Wayland gibt PipeWire-FD und
  Portal-Session frei; Tastatureingaben nutzen den vom Viewer gesendeten
  Layout-`key` (QWERTZ, Umlaute); Capture und Encode laufen nicht mehr auf
  tokio-Workern; UPnP-Adresse wird nicht mehr prozesslebenslang gecacht;
  Debug-Log mit 0600 und ohne Symlink-Verfolgung.
- **Backend:** Server-seitige WS-Pings räumen stille Viewer-Sockets auf
  („session full“-Sackgasse); Frames vor `unattended-hello` werden gepuffert
  statt fatal beantwortet; SIGTERM/SIGINT beenden sauber; Download-Proxy
  antwortet 502 mit Timeout; Purge-Log zählt alle Tabellen; Migrations-
  `PRAGMA foreign_keys` wirkt wieder; `?limit=1.5` und doppelte `q`-Parameter
  liefern 400 statt 500; Feedback-Mutation und Audit in einer Transaktion.
- **Dashboard:** Fokus kehrt nach Modals zum Auslöser zurück; 401 aus späten
  Antworten navigiert nicht mehr aus einer anderen View; Admin-Routen ohne
  Sitzung führen zum Login statt zur 403-Seite; 423/429 werden deutsch
  angezeigt; Intervall- und Timer-Leaks behoben.
- **Website/CSP:** Inline-`<style>` der Vergleichsseiten und der 404-Seite
  lagen unter `style-src 'self'` — die Tabellen erschienen live unformatiert.
  Stile liegen jetzt in `/compare.css` und `/404.css`; Guard-Test.
- **Ops:** `deploy.sh` taggte das neue Image unter dem laufenden SHA um, sodass
  `--rollback` das neue Image startete; Rollback sichert jetzt auch
  viewer-/dashboard-dist; Actions per SHA gepinnt; SSH-Host-Key gepinnt;
  `busybox` gepinnt; Ops-Shell-Tests in CI; Windows-Emulator-Smoke ist pro
  Release in vier Minuten wiederholbar (`.win-test/run.sh`).

### Geändert

- Dokumentation: `docs/protocol.md` (Transport-Liveness, Close-Codes,
  `attemptId`, `key`, REST-Verträge), `docs/footguns.md`, `INSTALL*.md`,
  `README.md`, `docs/encryption-architecture.md` (DTLS 1.2, TTLs) und dieses
  Changelog (0.6.5–0.7.0 nachgetragen) gegen den Code abgeglichen.
- Toter Code entfernt (u. a. `TurnConfig.realm`, die `url`-Abhängigkeit,
  Legacy-CSS-Tokens, stale `eslint-disable`); Backend-Tests
  werden in CI typgeprüft; Backend-Image ohne devDependencies.

## [0.7.0] — 2026-08-31

### Hinzugefügt

- **Die Bildqualität passt sich der Leitung an.** Der Encoder lief seit jeher
  mit festen 2000 kbps, egal was die Verbindung hergab — auf einem
  Handy-Hotspot oder einem dünnen DSL-Upload hieß das dauerhaft zerrissenes
  oder einfrierendes Bild ohne Weg zurück (gh #120). Der Sharer liest jetzt die
  Receiver-Reports des Helfers (RFC 3550) und regelt die Bitrate nach dem
  verlustbasierten GCC-Controller in beide Richtungen: runter, wenn Pakete
  verloren gehen, wieder hoch, sobald die Leitung es trägt; REMB wird als
  Obergrenze berücksichtigt. `bitrate_controller.rs` ist pur und trägt eine
  Closed-Loop-Simulation gegen einen Engpass-Link als Test.

### Behoben

- Die geregelte Bitrate startet mit jeder Sitzung wieder beim Ausgangswert
  statt beim Endwert der vorigen.
- Download-Seite: die Installationsbefehle im Text werden mit dem Release
  mitgebumpt (bisher nannten sie nach dem Bump die Vorversion); Guard in
  `viewer/tests/marketing-pages.test.ts`. Windows-Smoke-Harness repariert.

## [0.6.9] — 2026-08-31

Ersetzt das zurückgezogene 0.6.8 (s. u.) — gleicher Inhalt plus zwei Fixes,
die dort fehlten.

### Behoben

- **Kein schwarzes Bild mehr bei ruhendem Bildschirm.** Der einzige Keyframe
  wurde vor ICE-`connected` encodiert und verpuffte; ein statischer Bildschirm
  löst keinen weiteren aus, und die Picture-Loss-Indication des Helfers wurde
  nie gelesen. Der Sharer sendet jetzt beim Verbinden einen Keyframe und
  beantwortet PLI.
- **Keyframe-Anfragen sind gedrosselt** (max. eine pro Sekunde für
  Viewer-getriebene Anfragen) — ohne Throttle beantwortete 0.6.8 Paketverlust
  mit noch mehr Bytes, was auf verlustreichen Leitungen einen Keyframe pro
  Frame erzwang.
- **Teilen endet, wenn die Gegenseite weg ist.** ICE `disconnected` (10 s
  Karenz für WLAN-Aussetzer), `failed` und `closed` wurden im Sharer
  verworfen; Aufnahme, Encoder und Relay liefen unbemerkt weiter. Die
  Viewer-Policy (`ice-state-handler.ts`) ist jetzt auf den Sharer gespiegelt.

## [0.6.8] — 2026-08-31 [YANKED]

Zurückgezogen (`gh release edit v0.6.8 --prerelease`): der Build enthielt die
PLI-Antwort, aber weder den Keyframe-Throttle noch den ICE-Teardown — auf
verlustreichen Leitungen entstand eine Rückkopplungsschleife. Die Live-Seite
war nie betroffen (Buttons sind seit 0.6.6 auf `?tag=` gepinnt). Nutze 0.6.9.

## [0.6.7] — 2026-08-29

### Hinzugefügt

- **Verbindungs-Statistik für gepairte Geräte** (gh #109): Dauer und Art
  (direkt/Relay) jeder Verbindung landen im Geräte-Protokoll des Dashboards.

### Behoben

- **Die Geräte-ID steht wieder in der Statuszeile** — im unbeaufsichtigten
  Modus zeigte die App nur „Verbunden", ohne die Nummer, die der Helfer
  eintippen muss.
- **Entkoppeln wirkt jetzt auch serverseitig** und räumt die
  Rate-Limit-Buckets des Geräts mit ab (bisher blieb eine Zeile zu einem
  gelöschten Gerät dauerhaft stehen).
- Admin-Nutzersuche: der Debounce überlebte den Seitenwechsel nicht mehr und
  konnte den Admin nicht mehr auf `/login` werfen.

### Sicherheit

- Dateitransfer: `image/svg+xml` fällt nicht mehr durch die MIME-Allow-List
  (SVG kann Script tragen).

## [0.6.6] — 2026-08-28

### Behoben

- **Verbindet sich auch auf frisch installiertem Windows.** rustls vertraute
  nur dem OS-Zertifikatsspeicher, den Windows erst lazy befüllt — auf einem
  frischen Windows 11 scheiterte jede Verbindung mit `UnknownIssuer`, obwohl
  Edge dieselbe Seite lud (ISRG Root X2). Beide Signaling-WebSockets nutzen
  jetzt OS-Store **plus** Mozilla-Bundle als Untergrenze; private CAs für
  Self-Hoster funktionieren weiter.

## [0.6.5] — 2026-08-28

### Sicherheit

- **Ein einzelnes fehlerhaftes Datenpaket konnte den Signaling-Server
  beenden** und alle laufenden Sitzungen trennen (nicht-Objekt-JSON-Frame).
  Wird jetzt mit `bad-message` abgewiesen.
- **Account-Sperre kappt den unbeaufsichtigten Zugriff tatsächlich** — ein
  suspendierter Account konnte sich bisher weiter über gepairte Geräte
  verbinden.

### Behoben

- **Zugriff entziehen beendet die Sitzung sofort** — Gerät im Dashboard
  löschen oder den unbeaufsichtigten Modus abschalten trennt eine gerade
  laufende Fernsteuerung.
- **Pause-Taste gibt gedrückte Tasten frei** — pausierte man mitten im
  Ziehen, blieb die Maustaste am System gedrückt.
- Der Sharer schließt den Peer, wenn `start_streaming` nach dem Aufbau
  fehlschlägt (kein hängender Peer mehr).
- „Beenden" bleibt sichtbar, während auf das erste Bild gewartet wird.
- Dashboard: fehlende Route für die E-Mail-Änderungs-Bestätigung ergänzt.
- Download-Seite: alle Buttons sind auf `?tag=vX.Y.Z` gepinnt, damit ein
  laufender Release-Vorgang keine 404/502 auf der Live-Seite erzeugt.

## [0.6.4] — 2026-07-02

### Behoben

- **Unbeaufsichtigter Zugriff: nur der erste Helfer konnte sich verbinden.**
  `disconnect_streaming` verwarf beim Teardown den vom Heartbeat verwalteten
  Outbound-Kanal, sodass jeder weitere Viewer keine SDP-Antwort mehr erhielt
  (schwarzer Bildschirm). Der Unattended-Kanal überlebt jetzt den
  Per-Viewer-Teardown; die Webview räumt einen stehengebliebenen Peer vor dem
  Neustart ab.
- **Reconnect-Backoff wurde nach einer gesunden Sitzung nicht zurückgesetzt** —
  nach mehreren kurzen Aussetzern konnte ein Reconnect bis zu ~90 s dauern.
  Eine gesunde Verbindung startet die Backoff-Kurve jetzt neu (hält die
  30-s-Session-Reuse-Zusage).
- **Ad-hoc: ein Ersatz-Helfer auf demselben Code muss neu bestätigt werden.**
  Nach dem Verlassen des ersten Helfers blieb die Sitzung „bestätigt", sodass
  ein neuer Helfer ohne Freigabe durchgereicht wurde und der Teilende ihn nicht
  ablehnen konnte.
- **Dashboard:** eine langsame Server-Antwort überschrieb nicht mehr die neue
  Seite nach schnellem Weiterklicken; Router-/Timer-Listener-Leaks behoben.
- Hinweis zur kostenlosen Relay-Zeit wird jetzt auch dem Teilenden angezeigt;
  Bildschirmaufnahme-Fehler landen im Diagnose-Log statt verloren zu gehen.

### Sicherheit

- **Löschen eines Geräts/Accounts trennt die aktive Verbindung sofort.** Zuvor
  blieb ein widerrufenes Gerät bis zum nächsten Reconnect verbunden.
- **Der Sharer kann sich per eigenem Geräte-Token selbst entkoppeln** (der
  „Entkoppeln"-Button widerruft jetzt auch serverseitig; ein Token kann nur das
  eigene Gerät löschen).
- **Signaling gegen einen Absturz gehärtet:** eine FK-Verletzung beim
  Verbindungs-Log (Gerät während offener Verbindung gelöscht) beendet nicht mehr
  den ganzen Backend-Prozess.

## [0.6.3] — 2026-06-22

### Behoben

- **Flüssigere Übertragung auf Windows ohne GPU / über Remotedesktop.** Der
  VP8-Encoder lief mit der langsamsten Bewegungssuche (cpu-used=0) und kam beim
  Software-Encoding eines ganzen Desktops auf GPU-losen Hosts nicht hinterher —
  das Bild ruckelte stark. Encoder jetzt auf Echtzeit getrimmt
  (`VP8E_SET_CPUUSED=8`, `VPX_CBR`, geringe Latenz). Das „alive"-Diagnose-Log
  nennt zusätzlich effektive FPS + mittlere Encode-Zeit zur weiteren Analyse.

## [0.6.2] — 2026-06-22

### Behoben

- **Windows-Bildschirmaufnahme schlug fehl.** Der 0.6.0-Windows-Build brach mit
  „Streamen konnte nicht gestartet werden" ab (`E_NOINTERFACE`), weil der
  Capture-Worker-Thread kein initialisiertes COM/WinRT-Apartment hatte. Fix:
  `CoInitializeEx(MTA)`-RAII-Guard auf dem Capture-Thread + GDI-BitBlt-Fallback
  für RDP / Hosts ohne GPU (inkl. 3-s-First-Frame-Probe, ab der WGC als
  unbrauchbar gilt).

### Sicherheit

- **Diagnose-Log gehärtet** — auf Unix mit `O_NOFOLLOW` + Mode `0600` atomar
  angelegt (kein Symlink-Redirect, kein Mitlesen durch andere lokale Nutzer).
- **TURN-URLs redacten IP-Literale** vor dem Logging (keine Relay-Infra-Preisgabe).
- **GDI-Capture-Härtung** — als `!Send` markiert, `checked_mul` auf die
  Frame-Buffer-Größe, `SelectObject`-`HGDI_ERROR`-Check; Dateiübertragung
  schützt Windows-Reserved-Names (CON/NUL/COM1…).

### Geändert

- **Code-Ablauf-UX** — ein vollständiger Teardown (Beenden) gibt den Ad-hoc-Code
  frei und entfernt ihn vom Bildschirm; ein reiner Viewer-Wechsel behält ihn.
  Der Sekunden-Countdown spammt Screenreader nicht mehr (`aria-live` entfernt).

## [0.6.0] — 2026-06-16

### Hinzugefügt

- **Land des Zuschauers im Bestätigungsdialog** — beim Ad-hoc-Verbinden zeigt
  der Sharer das Land der anfragenden Person an (optionaler GeoIP-Lookup).

### Geändert

- **„Calm Fresh"-Design** für die Sharer-Oberfläche (emerald/mint, AA-Kontrast
  in hell und dunkel), plus Härtungen (kein IP-basiertes Auto-Akzeptieren,
  Cleartext-URL-Schutz) und aktualisierte Abhängigkeiten. Linux + Windows über
  die Release-CI; macOS weiterhin nicht gebaut.

## [0.5.0] — 2026-05-29

Bündelt die Ergebnisse eines Security- und UX-Reviews.

### Sicherheit

- **TURN-Relay-SSRF geschlossen.** coturn verweigert jetzt Relays zu allen
  Special-Use-/Private-Bereichen (RFC1918, Loopback, Link-Local inkl.
  Cloud-Metadata `169.254.169.254`, CGNAT, IPv4-mapped IPv6) — ein Client mit
  TURN-Credentials kann den Relay nicht mehr als internen Port-Scanner gegen
  Backend, Matomo oder Nachbar-Container missbrauchen.
- **`X-Forwarded-For`-Spoofing entschärft.** Das Backend traut nur noch genau
  einem Proxy-Hop (`trustProxy: 1` statt `true`), damit eine gefälschte
  XFF-Kette die Per-IP-Rate-Limits nicht aushebeln kann.
- **Feedback-Endpoint gegen argon2-DoS gehärtet.** Der Sharer-Bearer-Pfad von
  `POST /api/feedback` hat ein eigenes, engeres Per-IP-Limit vor dem
  argon2-Verify (analog zum Signaling-Bearer-Cap).

### Geändert

- **Viewer: verständliche Fehlermeldungen statt Roh-Codes.** Falscher/
  abgelaufener Code, gesperrter Code, abgelehnte Anfrage usw. erscheinen jetzt
  als deutscher Klartext mit Handlungspfad statt `Fehler: invalid-code …`.
- **Viewer: kein Endlos-Spinner mehr.** Ein Connect-Timeout (mit Firewall-
  Hinweis, wenn kein Relay erreichbar war) und ein sichtbarer
  „Abbrechen"-Button geben immer einen Ausweg aus „Warte auf Bestätigung…".
- **Downloads auf der Startseite laufen über den Proxy.** Die Windows-Buttons
  zeigen nicht mehr direkt auf GitHub (keine IP an Dritte, server-seitiger
  Zähler) — konsistent mit der `/download/`-Seite.

### Behoben

- Defekter „Setup-Installer"-Link auf der Startseite (zeigte auf ein nicht
  existierendes Asset → 404).
- Zwei latente Typfehler im Sharer-Webview (nie typgeprüft, da der Build via
  esbuild läuft).

### Intern

- Geteilter Per-IP-Rate-Limiter (`rate-limit.ts`), CI-Jobs für Dashboard +
  Sharer-Webview, `tsc --noEmit`-Gates, Dashboard-Coverage-Tooling,
  Sharer-`tsconfig.json`, Entfernung veralteter `dead_code`-Allows,
  Protokoll-Doku für den Unattended-Flow.

## [0.4.5] — 2026-05-21

### Hinzugefügt

- **Update-Notifier im Sharer.** Beim App-Start ein einmaliger Check
  gegen die GitHub-Releases-API; wenn eine neuere Version verfügbar
  ist, erscheint ein blauer Banner mit Link auf
  [auffi.app/download/](https://auffi.app/download/). Bei Netzwerk-
  oder Parse-Fehler bleibt der Banner versteckt — kein „konnte nicht
  prüfen"-Toast.
- **Download-Proxy via `auffi.app`.** Statt auf GitHub-Releases zu
  redirecten, streamt der Backend die Asset-Bytes direkt durch (Route
  `/api/downloads/file/:asset`, optional `?tag=vX.Y.Z` zum Pinnen). Per-
  Version-Counter inkrementiert serverseitig — kein Client-JS-Hop mehr.

### Behoben

- **HEAD-Requests bumpen den Download-Counter nicht mehr** und fetchen
  den Upstream nicht. Link-Preview-Crawler und Uptime-Checks zählen
  jetzt nicht mehr als echte Downloads.

## [0.4.4] — 2026-05-20

### Behoben

- **Windows: Cursor-Flicker eliminiert.** Die System-Cursor flackerte
  sichtbar, sobald ein Viewer verbunden war. Ursache war eine pro Frame
  neu geöffnete WGC-Capture-Session (~30/s), die DWMs Cursor-Compositing
  fortlaufend umschaltete. Jetzt eine persistente Capture-Session pro
  Stream-Lifetime.
- **Sauberes Capture-Stopp** auf Windows und Linux/X11. Nach dem Trennen
  blieb der Capture-Thread weiterlaufen, bis der Sharer komplett beendet
  wurde. Stop-Signal wird jetzt zuverlässig innerhalb von ≤500 ms erkannt.

### Geändert

- Windows-Asset-Naming wechselt auf das Tauri-Standard-Schema
  (`Auffi_0.4.4_x64-setup.exe` und `Auffi_0.4.4_x64_en-US.msi` statt der
  bisherigen `auffi-sharer-windows-x64-*.exe`).

## [0.4.3] — 2026-05-20

### Hinzugefügt

- **Markanter „Verbinden"-Notch** oben mittig auf der Website (#104).
  Springt auf der Hauptseite per Klick mit weichem Scroll + Fokus zur
  Code-Eingabe; auf den Marketing-Subpages (Impressum, Datenschutz,
  Download) führt der Notch zurück zur Startseite und fokussiert dort
  den Code-Input.

## [0.4.2] — 2026-05-17

### Sicherheit

- **8 transitive CVEs in der TLS-Stack gepatcht** (RUSTSEC-2026-0046 /
  0047 / 0048 / 0049 / 0098 / 0099 / 0104). Drei High-Severity (Cert-
  Chain-Bypass, Signatur-Bypass, CRL-Logik in aws-lc) und vier Medium
  in rustls-webpki (Name-Constraints, CRL-Panic). Empfohlen für alle
  gepairten Unattended-Geräte.

## [0.4.1] — 2026-05-17

### Behoben

- **Sharer-Steuerung-Lockup nach Trennen.** Eine evtl. noch gehaltene
  Maustaste blieb beim Browser-Disconnect „gedrückt"; das eigene Klicken
  war danach unbrauchbar bis der Sharer-Prozess komplett beendet wurde.
  Automatisches Release-on-Drop in der Input-Pipeline (#97).

## [0.4.0] — 2026-05-14

### Hinzugefügt

- **Unattended Access** — Geräte einmal pairen, dann ohne Code aus dem
  Dashboard verbinden. Auto-Accept oder Geräte-Passwort konfigurierbar
  pro Gerät.
- **Wayland-native Capture** — Plasma 6 und GNOME 47+ funktionieren
  nativ via GStreamer/PipeWire, kein XWayland-Fallback mehr.
- **Feedback-Dialog in der App** — direkt aus dem Sharer (im Unattended-
  Modus) oder dem Dashboard Bugs und Wünsche einreichen.
- **Konto + Dashboard** — Geräteliste, Connection-Log, Auto-Accept-
  Toggle, Geräte-Pairing über
  [auffi.app/dashboard/](https://auffi.app/dashboard/).

### Sicherheit

- **Härtungen** — argon2id für Passwörter, `__Host-`-Session-Cookies,
  Per-Account-Lockout, HMAC-ephemerale TURN-Credentials. Vollständiger
  Audit: [docs/security-review-2026-05.md](docs/security-review-2026-05.md).

[0.8.4]: https://github.com/phash/auffi/releases/tag/v0.8.4
[0.8.3]: https://github.com/phash/auffi/releases/tag/v0.8.3
[0.8.2]: https://github.com/phash/auffi/releases/tag/v0.8.2
[0.8.0]: https://github.com/phash/auffi/releases/tag/v0.8.0
[0.7.6]: https://github.com/phash/auffi/releases/tag/v0.7.6
[0.7.5]: https://github.com/phash/auffi/releases/tag/v0.7.5
[0.7.4]: https://github.com/phash/auffi/releases/tag/v0.7.4
[0.7.3]: https://github.com/phash/auffi/releases/tag/v0.7.3
[0.7.2]: https://github.com/phash/auffi/releases/tag/v0.7.2
[0.7.1]: https://github.com/phash/auffi/releases/tag/v0.7.1
[0.7.0]: https://github.com/phash/auffi/releases/tag/v0.7.0
[0.6.9]: https://github.com/phash/auffi/releases/tag/v0.6.9
[0.6.8]: https://github.com/phash/auffi/releases/tag/v0.6.8
[0.6.7]: https://github.com/phash/auffi/releases/tag/v0.6.7
[0.6.6]: https://github.com/phash/auffi/releases/tag/v0.6.6
[0.6.5]: https://github.com/phash/auffi/releases/tag/v0.6.5
[0.6.4]: https://github.com/phash/auffi/releases/tag/v0.6.4
[0.6.3]: https://github.com/phash/auffi/releases/tag/v0.6.3
[0.6.2]: https://github.com/phash/auffi/releases/tag/v0.6.2
[0.6.0]: https://github.com/phash/auffi/releases/tag/v0.6.0
[0.5.0]: https://github.com/phash/auffi/releases/tag/v0.5.0
[0.4.5]: https://github.com/phash/auffi/releases/tag/v0.4.5
[0.4.4]: https://github.com/phash/auffi/releases/tag/v0.4.4
[0.4.3]: https://github.com/phash/auffi/releases/tag/v0.4.3
[0.4.2]: https://github.com/phash/auffi/releases/tag/v0.4.2
[0.4.1]: https://github.com/phash/auffi/releases/tag/v0.4.1
[0.4.0]: https://github.com/phash/auffi/releases/tag/v0.4.0
