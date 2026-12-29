import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  recipient: { type: mongoose.Schema.Types.ObjectId, required: true },
  eventId: { type: String, required: true },
  auctionId: { type: mongoose.Schema.Types.ObjectId, required: true },
  type: { type: String, required: true },
  message: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  readAt: { type: Date, default: null },
});
schema.index({ recipient: 1, eventId: 1 }, { unique: true });
schema.index({ recipient: 1, _id: -1 });
schema.index({ recipient: 1, readAt: 1, _id: -1 });

export const Notification = mongoose.model('Notification', schema);

// Business events have stable IDs. Replaying one must preserve an existing readAt.
export async function saveAlerts(entries, session) {
  if (!entries.length) return 0;
  const operations = entries.map(({ user, alert }) => ({
    updateOne: {
      filter: { recipient: user, eventId: alert.id },
      update: { $setOnInsert: {
        auctionId: alert.auctionId, type: alert.type, message: alert.message,
        createdAt: new Date(), readAt: null,
      } },
      upsert: true,
    },
  }));
  const result = await Notification.bulkWrite(operations, { session, ordered: true });
  return result.upsertedCount;
}
