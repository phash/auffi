-- Reports go to the MRD board (mrd-report-1) and are not stored here; the old
-- account-bound inbox and the audit rows that quote its bodies are emptied.
-- The table itself stays until a later release: the previous image still
-- deletes accounts and purges through it, so dropping it now would break a
-- rollback.
DELETE FROM audit_log WHERE target_type = 'feedback';
DELETE FROM feedback;
