/**
 * Billing PR 2: moves every person's unspent personal balance (`extraMicros`) to the oldest active workspace they own,
 * and re-points their top-up records there so refunds debit the workspace. A person who owns no workspace is reported
 * as held, and nothing of theirs is written. Dry run by default; safe to run again (migrated records are skipped).
 * Prints the report as CSV on stdout and the totals on stderr.
 *
 *   MONGODB_URI=... npx tsx scripts/migrate-personal-credits.ts > report.csv           # report only
 *   MONGODB_URI=... npx tsx scripts/migrate-personal-credits.ts --apply > report.csv   # write it
 *
 * Order (design §2): staging dry run → prod dry run → Malachi reviews the report → --apply, after PR 4 is live, before PR 5.
 */
import { createMongoDb } from '../src/db/mongo.js';
import { migratePersonalCredits, migrationCsv, migrationTotals } from '../src/billing/migratePersonal.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');
const apply = process.argv.includes('--apply');

const db = createMongoDb(uri, process.env.MONGODB_DB ?? 'parly', { buildIndexes: apply });
try {
  const rows = await migratePersonalCredits(db, { apply });
  console.log(migrationCsv(rows));
  console.error(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...migrationTotals(rows) }, null, 2));
} finally {
  await db.terminate();
}
