import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import sharp from 'sharp';
import { requireUser } from './auth.js';
export const publicStates = ['active', 'available', 'sold', 'unsold'];

export const Listing = mongoose.model('Listing', new mongoose.Schema({
  seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

  title: { type: String, required: true },

  description: { type: String, required: true },

  mode: { type: String, enum: ['auction', 'direct'], required: true },

  status: {
  type: String,
  enum: ['active', 'available', 'sold', 'unsold', 'hidden', 'pending', 'rejected'],
  required: true,
},

closedAt: {
  type: Date,
},

  priceCents: { type: Number, required: true },

  highestBidCents: {
    type: Number,
  },

  highestBid: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Bid',
  },

  bidCount: {
    type: Number,
    default: 0,
  },

  endsAt: Date,

  reviewVersion: { type: Number, default: 0 },
  reports: { type: [{ by: String, reason: String, at: Date }], select: false, default: undefined },
  decisions: {
    type: [{ by: String, note: String, action: String, at: Date, reports: [mongoose.Schema.Types.Mixed] }],
    select: false, default: undefined,
  },

  image: { type: Buffer, required: true, select: false },

},

  { timestamps: true }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 5 },
});

export const listings = Router();

listings.get('/', async (request, response) => {

  const items = await Listing.aggregate([
    { $match: { status: { $in: publicStates } } },
    {
      $sort: {
        createdAt: -1,
        _id: -1,
      },
    },

    {
      $limit: 50,
    },

    {
      $project: {
        title: 1,
        description: 1,
        mode: 1,
        priceCents: 1,
        endsAt: 1,
        serverNow: { $cond: [{ $eq: ['$mode', 'auction'] }, '$$NOW', '$$REMOVE'] },
        highestBidCents: 1,
        bidCount: 1,
        status: 1,
        closedAt: 1,

        isOwner: {
          $eq: [
            { $toString: '$seller' },
            request.session.userId ?? null,
          ],
        },

        biddingOpen: {
          $and: [
            { $eq: ['$mode', 'auction'] },
            { $eq: ['$status', 'active'] },
            { $gt: ['$endsAt', '$$NOW'] },
          ],
        },
      },
    },
  ]);

  response.set('Cache-Control', 'private, no-store');
  response.json(items);
});

listings.get('/mine', requireUser, async (req, res) => {
  const rows = await Listing.find({ seller: req.session.userId })
    .select('title status +decisions').sort({ createdAt: -1 }).limit(50).lean();
  res.set('Cache-Control', 'private, no-store').json(rows.map(row => ({
    id: row._id, title: row.title, status: row.status,
    reason: row.status === 'rejected' ? row.decisions?.at(-1)?.note : undefined,
  })));
});

listings.get('/:id/image', async (request, response) => {
  if (!mongoose.isObjectIdOrHexString(request.params.id)) {
    return response.status(404).end();
  }

  const listing = await Listing.findOne({ _id: request.params.id, status: { $in: publicStates } }).select('+image');
  if (!listing) return response.status(404).end();
  response.set('Cache-Control', 'no-store').type('image/webp').send(listing.image);
});

listings.post('/', requireUser, upload.single('image'), async (request, response) => {
  const title = request.body?.title?.trim();
  const description = request.body?.description?.trim();
  const mode = request.body?.mode;
  const price = request.body?.price ?? '';

  if (!title || title.length > 100 || !description || description.length > 1000) {
    return response.status(400).json({ message: 'Enter a title and description within the limits.' });
  }

  if (!['auction', 'direct'].includes(mode) || !/^\d{1,7}(\.\d{1,2})?$/.test(price)) {
    return response.status(400).json({ message: 'Choose a sale mode and enter a valid price.' });
  }

  const [dollars, cents = ''] = price.split('.');
  const priceCents = Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
  const endsAt = mode === 'auction' ? new Date(request.body?.endsAt ?? '') : undefined;

  if (priceCents < 1 || (endsAt && !(endsAt.getTime() > Date.now()))) {
    return response.status(400).json({ message: 'Use a positive price and a future end time for auctions.' });
  }

  if (!request.file) {
    return response.status(400).json({ message: 'Choose a JPEG, PNG, or WebP image.' });
  }

  let image;
  try {
    const photo = sharp(request.file.buffer, { limitInputPixels: 20_000_000 });
    const { format } = await photo.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format)) throw new Error('Unsupported format');
    image = await photo.rotate().resize({
      width: 1200,
      height: 1200,
      fit: 'inside',
      withoutEnlargement: true,
    }).webp().toBuffer();
  } catch {
    return response.status(400).json({ message: 'Use a valid JPEG, PNG, or WebP image.' });
  }

  const listing = await Listing.create({
    seller: request.session.userId,
    title,
    description,
    mode,
    status: 'pending',
    priceCents,
    endsAt,
    image,
  });


  response.status(201).json({ id: listing.id });
});
