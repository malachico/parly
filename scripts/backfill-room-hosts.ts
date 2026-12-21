/**
 * Room host workspace PR 9: gives every old room without a host the host it would have had at creation.
 * Dry run by default; --apply writes. Safe to run again (rooms with a host are skipped; host-lost rooms stay reported).
 *
 *   MONGODB_URI=... npx tsx scripts/backfill-room-hosts.ts > report.csv
 *   MONGODB_URI=... npx tsx scripts/backfill-room-hosts.ts --apply > report.csv
 */
import { createMongoDb } from '../src/db/mongo.js';
import { backfillCsv, backfillRoomHosts, backfillTotals } from '../src/rooms/backfillHosts.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');
const apply = process.argv.includes('--apply');

const db = createMongoDb(uri, process.env.MONGODB_DB ?? 'parly', { buildIndexes: apply });
try {
  const rows = await backfillRoomHosts(db, { apply });
  console.log(backfillCsv(rows));
  console.error(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...backfillTotals(rows) }, null, 2));
} finally {
  await db.terminate();
}
