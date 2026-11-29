-- Reports go to the MRD board (mrd-report-1) and are not stored here; the old
-- account-bound inbox and the audit rows that quote its bodies go with it.
DELETE FROM audit_log WHERE target_type = 'feedback';
DROP TABLE IF EXISTS feedback;
