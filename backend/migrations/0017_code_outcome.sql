-- Ad-hoc-Verbindungsergebnis pro Code (Spec 2026-12-11-adhoc-connection-outcome).
-- Weiterhin KEINE PII: nur Zeitstempel, Stufen und Gruende. Zeilen von vor
-- dieser Migration bleiben NULL und werden vom Funnel ueber applied_at
-- dieser Migration ausgeschlossen. Retention unveraendert 365 Tage (purge.ts).

ALTER TABLE code_events ADD COLUMN joined_at INTEGER;
ALTER TABLE code_events ADD COLUMN confirmed_at INTEGER;
ALTER TABLE code_events ADD COLUMN connected_at INTEGER;
ALTER TABLE code_events ADD COLUMN connection_type TEXT;
ALTER TABLE code_events ADD COLUMN media_failure TEXT;
ALTER TABLE code_events ADD COLUMN end_reason TEXT;
ALTER TABLE code_events ADD COLUMN rejoins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE code_events ADD COLUMN last_viewer_left_at INTEGER;
ALTER TABLE code_events ADD COLUMN ended_at INTEGER;
