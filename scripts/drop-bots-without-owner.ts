/**
 * One-time cleanup for "a bot is only in a channel its owner is in": takes every bot out of the channels its owner
 * isn't in, the way dropChannelMember does (membership, co-ownership, role). Channels the bot created are only
 * listed, not touched, so no channel loses its creator. Dry run by default.
 *
 *   MONGODB_URI=... npx tsx scripts/drop-bots-without-owner.ts           # print what would change
 *   MONGODB_URI=... npx tsx scripts/drop-bots-without-owner.ts --apply   # write it
 */
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');
const apply = process.argv.includes('--apply');

const client = new MongoClient(uri, { ignoreUndefined: true });
try {
  const db = client.db(process.env.MONGODB_DB ?? 'parly');
  const agents = db.collection<{ _id: string; name?: string; ownerId?: string; channels?: string[] }>('agents');
  const channels = db.collection<{ _id: string; name?: string; ownerId?: string }>('channels');
  let dropped = 0;
  for (const bot of await agents.find({ ownerId: { $type: 'string' }, 'channels.0': { $exists: true } }).toArray()) {
    const owner = await agents.findOne({ _id: bot.ownerId! });
    const orphaned = (bot.channels ?? []).filter((c) => !(owner?.channels ?? []).includes(c));
    for (const channelId of orphaned) {
      const channel = await channels.findOne({ _id: channelId });
      const where = `${bot.name ?? bot._id} in #${channel?.name ?? channelId} (owner ${owner?.name ?? bot.ownerId})`;
      if (channel?.ownerId === bot._id) {
        console.log(`skip, bot created it: ${where}`);
        continue;
      }
      console.log(`${apply ? 'drop' : 'would drop'}: ${where}`);
      dropped++;
      if (!apply) continue;
      await agents.updateOne({ _id: bot._id }, { $pull: { channels: channelId } });
      await channels.updateOne({ _id: channelId }, { $pull: { ownerIds: bot._id }, $unset: { [`roles.${bot._id}`]: '' } });
    }
  }
  console.log(`${dropped} membership(s) ${apply ? 'dropped' : 'to drop'}`);
} finally {
  await client.close();
}
