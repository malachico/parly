/**
 * Legacy billing → per-workspace billing (pricing-design §12). Dry run by default: prints every change,
 * Paddle call and upgrade email without making them. Idempotent (migrated docs carry `legacyMigratedAt`).
 *
 *   MONGODB_URI=... npx tsx scripts/migrate-billing.ts                                    # print the plan
 *   MONGODB_URI=... PADDLE_API_KEY=... PADDLE_ENV=production npx tsx scripts/migrate-billing.ts --apply
 *
 * Emails are printed, never sent. Uses createMongoDb, whose first read runs the hub's startup
 * ensureIndexes + company-kind backfill (both no-ops on a database the hub already runs on).
 */
import { createMongoDb } from '../src/db/mongo.js';
import { Billing } from '../src/billing/billing.js';
import { migrateBilling } from '../src/billing/migrate.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');
const apply = process.argv.includes('--apply');
const apiKey = process.env.PADDLE_API_KEY;
if (apply && !apiKey) throw new Error('PADDLE_API_KEY is required with --apply (Pro subscriptions are cancelled at period end)');

const db = createMongoDb(uri, process.env.MONGODB_DB ?? 'parly');
try {
  const paddle = apiKey
    ? new Billing(db, { apiKey, webhookSecret: process.env.PADDLE_WEBHOOK_SECRET ?? '', environment: process.env.PADDLE_ENV === 'production' ? 'production' : 'sandbox', prices: {} })
    : undefined;
  const r = await migrateBilling(db, paddle, { apply, log: console.log });
  const section = (title: string, lines: string[]) => console.log(`\n${title} (${lines.length}):${lines.map((l) => `\n  ${l}`).join('')}`);
  section(apply ? 'Paddle calls made' : 'Paddle calls (not made)', r.paddle);
  section('Upgrade emails (not sent)', r.emails);
  section('Manual list', r.manual);
  console.log(`\n${apply ? 'Applied' : 'Dry run'}:`, r.counts);
} finally {
  await db.terminate();
}
