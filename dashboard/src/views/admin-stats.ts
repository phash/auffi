// /dashboard/admin/stats — admin-only operational overview.
//
// Aggregiert /api/admin/stats (Users, Devices, Connections, System) und
// /api/admin/stats/codes (Code-Mints — DB-Tracking, parallel zu Matomo —
// plus Ad-hoc-Verbindungs-Funnel).
// Non-Admin-Aufruf landet auf einem 403 vom Backend; der UI zeigt das
// dann inline genauso wie die anderen Admin-Views.

import {
  fetchAdminCodeStats,
  fetchAdminStats,
  type AdminCodeOutcomes,
  type AdminCodeOutcomeWindow,
  type AdminCodeStats,
  type AdminFailedReason,
  type AdminStats,
} from "../api.js";
import { formatBytes, formatUptime } from "../format.js";
import { type RouteContext, type RouteRenderer } from "../router.js";
import { redirectToLogin, reprobeIfAdminRevoked } from "../session.js";

export const renderAdminStats: RouteRenderer = (
  root: HTMLElement,
  _ctx: RouteContext,
) => {
  while (root.firstChild) root.removeChild(root.firstChild);

  const card = document.createElement("section");
  card.className = "card";

  const h1 = document.createElement("h1");
  h1.textContent = "Stats (Admin)";
  card.appendChild(h1);

  const status = document.createElement("p");
  status.className = "loading";
  status.textContent = "Lade Statistiken …";
  card.appendChild(status);

  root.appendChild(card);

  let unmounted = false;

  void (async (): Promise<void> => {
    const [statsRes, codesRes] = await Promise.all([
      fetchAdminStats(),
      fetchAdminCodeStats(),
    ]);
    if (unmounted) return;

    // Auth-first: 401 → Login. Beim 401 sind wir auf dem zweiten Aufruf
    // wahrscheinlich noch nicht weitergeroutet; die zweite Antwort
    // wird ignoriert weil navigate() den Routenwechsel triggert.
    if (
      (!statsRes.ok && statsRes.status === 401) ||
      (!codesRes.ok && codesRes.status === 401)
    ) {
      redirectToLogin();
      return;
    }

    if (!statsRes.ok || !codesRes.ok) {
      const which = !statsRes.ok ? statsRes : codesRes;
      // .ok ist hier garantiert false weil der Außen-If das prüft —
      // TS narrowt das aber nicht über die `||`-Verzweigung, also
      // cast über den Discriminant.
      const err = which as Extract<typeof which, { ok: false }>;
      reprobeIfAdminRevoked(err);
      status.className = "error";
      status.textContent =
        err.status === 403
          ? "Du musst Admin sein, um die Statistiken zu sehen."
          : `Fehler: ${err.message}`;
      return;
    }

    renderSections(root, statsRes.data, codesRes.data);
  })();

  return () => {
    unmounted = true;
  };
};

function renderSections(
  root: HTMLElement,
  stats: AdminStats,
  codes: AdminCodeStats,
): void {
  while (root.firstChild) root.removeChild(root.firstChild);

  const header = document.createElement("section");
  header.className = "card";
  const h1 = document.createElement("h1");
  h1.textContent = "Stats (Admin)";
  h1.style.margin = "0";
  header.appendChild(h1);
  root.appendChild(header);

  appendDlSection(root, "Code-Mints (DB)", [
    ["Gesamt", String(codes.total)],
    ["Letzte 24 h", String(codes.last24h)],
    ["Letzte 7 Tage", String(codes.last7d)],
    ["Letzte 30 Tage", String(codes.last30d)],
  ]);

  appendPerDaySection(root, codes.perDay);
  appendOutcomeSections(root, codes.outcomes);

  appendDlSection(root, "Nutzer", [
    ["Gesamt", String(stats.users.total)],
    ["Verifiziert", String(stats.users.verified)],
    ["Suspendiert", String(stats.users.suspended)],
    ["Aktiv 24 h / 7 d / 30 d", `${stats.users.active_24h} / ${stats.users.active_7d} / ${stats.users.active_30d}`],
    ["Neu 24 h / 7 d", `${stats.users.new_24h} / ${stats.users.new_7d}`],
  ]);

  appendDlSection(root, "Geräte (Unattended)", [
    ["Gesamt gepairt", String(stats.devices.total)],
    ["Online jetzt", String(stats.devices.online_now)],
    ["Gepairt 24 h", String(stats.devices.paired_24h)],
  ]);

  appendDlSection(root, "Verbindungen", [
    ["Heute", String(stats.connections.today)],
    ["Diese Woche", String(stats.connections.week)],
    ["Heute P2P", String(stats.connections.p2p_today)],
    ["Heute Relay", String(stats.connections.relay_today)],
    ["Heute Relay-Bytes", formatBytes(stats.connections.relay_bytes_today)],
  ]);

  appendDlSection(root, "System", [
    ["DB-Größe", formatBytes(stats.system.db_size_bytes)],
    ["Uptime", formatUptime(stats.system.uptime_seconds)],
  ]);
}

function appendDlSection(
  root: HTMLElement,
  title: string,
  rows: Array<[string, string]>,
): HTMLElement {
  const card = document.createElement("section");
  card.className = "card";
  const h2 = document.createElement("h2");
  h2.textContent = title;
  card.appendChild(h2);

  const dl = document.createElement("dl");
  dl.className = "stat-grid";
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  card.appendChild(dl);
  root.appendChild(card);
  return card;
}

const FAILED_LABELS: Record<AdminFailedReason, string> = {
  timeout: "Zeitüberschreitung",
  "ice-failed": "ICE fehlgeschlagen",
  "ice-disconnected": "Verbindung abgerissen",
  cancelled: "Helfer abgebrochen",
  error: "Fehler",
  "viewer-left": "Helfer gegangen",
  "sharer-left": "Sharer beendet",
};

const OUTCOME_SEGMENTS = [
  ["connected", "outcome-connected", "Mit Bild"],
  ["failed", "outcome-failed", "Fehlgeschlagen"],
  ["confirmedUnknown", "outcome-unknown", "Akzeptiert, Ergebnis unklar"],
  ["other", "outcome-other", "Nicht akzeptiert / nicht genutzt"],
] as const;

function percent(part: number, whole: number): string {
  return `${Math.round((part / whole) * 100)} %`;
}

function withShare(value: number, previous: number): string {
  return previous > 0 ? `${value} (${percent(value, previous)})` : String(value);
}

function formatSeconds(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
}

function formatDuration(s: number | null): string {
  if (s === null) return "–";
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

function sumValues(counts: Partial<Record<string, number>>): number {
  return Object.values(counts).reduce<number>((a, b) => a + (b ?? 0), 0);
}

function outcomeRows(w: AdminCodeOutcomeWindow): Array<[string, string]> {
  return [
    ["Versuche", String(w.attempts)],
    ["Beigetreten", withShare(w.joined, w.attempts)],
    ["Akzeptiert", withShare(w.confirmed, w.joined)],
    ["Mit Bild", withShare(w.connected, w.confirmed)],
    ["Fehlgeschlagen", String(w.failed)],
    ["Akzeptiert, Ergebnis unklar", String(w.confirmedUnknown)],
    ["Erfolgsquote", w.confirmed > 0 ? percent(w.connected, w.confirmed) : "–"],
    ["Direkt / Relay / unbekannt", `${w.p2p} / ${w.relay} / ${w.unknownType}`],
    ["Median Zeit bis Bild", formatSeconds(w.medianTimeToMediaMs)],
    ["Median Dauer", formatDuration(w.medianDurationS)],
    ["Abgelehnt", String(w.declined)],
    ["Abgebrochen vor Akzeptieren", String(sumValues(w.abandonedBy))],
    ["Wiederbeitritte", String(w.rejoins)],
  ];
}

function appendOutcomeSections(root: HTMLElement, outcomes: AdminCodeOutcomes): void {
  const week = appendDlSection(root, "Ad-hoc-Verbindungen (7 Tage)", outcomeRows(outcomes.last7d));
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent =
    outcomes.since === null
      ? "Noch keine Daten — die Erfassung beginnt mit dem Deploy."
      : `Daten seit ${new Date(outcomes.since).toLocaleDateString("de-DE", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          timeZone: "Europe/Berlin",
        })}`;
  week.insertBefore(note, week.querySelector("dl"));

  appendDlSection(root, "Ad-hoc-Verbindungen (30 Tage)", outcomeRows(outcomes.last30d));

  const reasons = Object.entries(outcomes.last30d.failedBy) as Array<[AdminFailedReason, number]>;
  appendDlSection(
    root,
    "Fehlgründe (30 Tage)",
    reasons.map(([reason, n]) => [FAILED_LABELS[reason], String(n)]),
  );

  appendOutcomePerDay(root, outcomes.perDay);
}

function appendOutcomePerDay(root: HTMLElement, perDay: AdminCodeOutcomes["perDay"]): void {
  const card = document.createElement("section");
  card.className = "card";
  const h2 = document.createElement("h2");
  h2.textContent = "Ergebnis pro Tag (Ad-hoc, letzte 30 Tage)";
  card.appendChild(h2);

  const legend = document.createElement("p");
  legend.className = "outcome-legend";
  for (const [, cls, label] of OUTCOME_SEGMENTS) {
    const item = document.createElement("span");
    item.className = "outcome-legend-item";
    const swatch = document.createElement("span");
    swatch.className = `outcome-swatch ${cls}`;
    item.appendChild(swatch);
    item.appendChild(document.createTextNode(label));
    legend.appendChild(item);
  }
  card.appendChild(legend);

  const totalOf = (row: AdminCodeOutcomes["perDay"][number]): number =>
    row.connected + row.failed + row.confirmedUnknown + row.other;
  const max = perDay.reduce((m, r) => Math.max(m, totalOf(r)), 0);
  const list = document.createElement("ul");
  list.className = "perday-list";
  for (const row of perDay) {
    const li = document.createElement("li");
    li.className = "perday-row outcome-row";

    const label = document.createElement("span");
    label.className = "perday-day";
    label.textContent = row.day;

    const bar = document.createElement("span");
    bar.className = "outcome-bar";
    // Inline widths: the shares are data, not style.
    bar.style.width = `${max > 0 ? (totalOf(row) / max) * 100 : 0}%`;
    const total = totalOf(row);
    for (const [key, cls] of OUTCOME_SEGMENTS) {
      const seg = document.createElement("span");
      seg.className = `outcome-seg ${cls}`;
      seg.style.width = `${total > 0 ? (row[key] / total) * 100 : 0}%`;
      bar.appendChild(seg);
    }

    const count = document.createElement("span");
    count.className = "perday-count";
    count.textContent = `${row.connected}/${total}`;

    li.appendChild(label);
    li.appendChild(bar);
    li.appendChild(count);
    list.appendChild(li);
  }
  card.appendChild(list);
  root.appendChild(card);
}

function appendPerDaySection(
  root: HTMLElement,
  perDay: AdminCodeStats["perDay"],
): void {
  const card = document.createElement("section");
  card.className = "card";
  const h2 = document.createElement("h2");
  h2.textContent = "Code-Mints pro Tag (letzte 30 Tage)";
  card.appendChild(h2);

  if (perDay.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Noch keine Code-Mints im 30-Tage-Fenster.";
    card.appendChild(p);
    root.appendChild(card);
    return;
  }

  const max = perDay.reduce((m, r) => (r.count > m ? r.count : m), 0);
  const list = document.createElement("ul");
  list.className = "perday-list";
  for (const row of perDay) {
    const li = document.createElement("li");
    li.className = "perday-row";

    const label = document.createElement("span");
    label.className = "perday-day";
    label.textContent = row.day;

    const bar = document.createElement("span");
    bar.className = "perday-bar";
    // Inline-Width statt CSS-Class — der prozentuale Wert ist
    // datenabhängig und gehört nicht in den Stylesheet.
    const pct = max > 0 ? (row.count / max) * 100 : 0;
    bar.style.width = `${pct}%`;

    const count = document.createElement("span");
    count.className = "perday-count";
    count.textContent = String(row.count);

    li.appendChild(label);
    li.appendChild(bar);
    li.appendChild(count);
    list.appendChild(li);
  }
  card.appendChild(list);
  root.appendChild(card);
}
