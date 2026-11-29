import type { Db } from "../db.js";
import type { UnattendedRegistry } from "../unattended.js";
import { deleteDeviceCascade } from "../devices/store.js";

/**
 * Hard-delete an account (DELETE /api/me and the admin delete share this).
 * FK cascades take sessions, tokens, devices and connection_log with it;
 * `alsoInTransaction` lets the caller commit its audit row atomically with
 * the delete.
 *
 * The live unattended sharers are force-closed only AFTER the commit: a
 * delete that fails (constraint, locked DB) must leave the account fully
 * working, not half-revoked. Their ids are read up front because the
 * cascade removes the device rows.
 */
export function deleteAccount(
  db: Db,
  registry: UnattendedRegistry | undefined,
  accountId: number,
  alsoInTransaction: () => void = () => {},
): void {
  const deviceIds = db
    .prepare<[number], { id: string }>("SELECT id FROM devices WHERE owner_account_id = ?")
    .all(accountId)
    .map((r) => r.id);
  db.transaction(() => {
    alsoInTransaction();
    // Rate-limit buckets are keyed by id string, not by FK, and a
    // partial-fail counter matches no purge predicate: without this they
    // outlive the account, and a re-minted device id inherits its counter.
    db.prepare("DELETE FROM rate_limit_buckets WHERE key = ?").run(`account:${accountId}:pwfail`);
    for (const id of deviceIds) deleteDeviceCascade(db, id);
    db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);
  })();
  if (registry) for (const id of deviceIds) registry.evict(id);
}
