import { purgeExpiredGiveawayRecords, retryGiveawayConfirmations } from './lib/giveaway-entry.mjs';
import { getGiveawayDb } from './lib/giveaway-firestore.mjs';

export const config = { schedule: '*/5 * * * *' };

export default async () => {
  const db = getGiveawayDb();
  await retryGiveawayConfirmations(db, {
    report: (stage) => console.error('[giveaways]', stage),
  });
  await purgeExpiredGiveawayRecords(db);
  return new Response(null, { status: 204 });
};
