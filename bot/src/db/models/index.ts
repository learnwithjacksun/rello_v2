import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const opts = { timestamps: true } as const;

/** One Rello user. Telegram link lives on the same doc (unset on /disconnect). */
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    telegramId: { type: String, index: true, sparse: true },
    chatId: { type: String },
    timezone: { type: String, default: 'UTC' },
    // Lightweight conversation state so flows survive restarts / cold starts
    state: { step: { type: String, default: '' }, data: { type: Schema.Types.Mixed, default: {} } },
  },
  opts,
);
export const User = mongoose.model('User', userSchema);
export type UserDoc = InferSchemaType<typeof userSchema> & { _id: mongoose.Types.ObjectId };

const otpSchema = new Schema({
  email: { type: String, default: '', index: true },
  telegramId: { type: String, index: true },
  chatId: String,
  codeHash: String,
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, index: { expires: 0 } },
});
export const Otp = mongoose.model('Otp', otpSchema);

/** Third-party API keys supplied by the user (encrypted). kind: omkar | zernio */
const apiKeySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    kind: { type: String, enum: ['omkar', 'zernio'], required: true },
    label: String,
    enc: { type: String, required: true },
  },
  opts,
);
export const ApiKey = mongoose.model('ApiKey', apiKeySchema);

/** A connected social account. `label` is the user's nickname: "TikTok – Gift". */
const socialSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    keyId: { type: Schema.Types.ObjectId, ref: 'ApiKey', required: true },
    externalId: { type: String, required: true }, // provider account id (never shown)
    platform: { type: String, required: true },
    handle: String,
    label: { type: String, required: true },
    status: { type: String, default: 'active' },
  },
  opts,
);
socialSchema.index({ keyId: 1, externalId: 1 }, { unique: true });
export const SocialAccount = mongoose.model('SocialAccount', socialSchema);

const mediaSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    url: { type: String, required: true }, // Cloudinary secure_url
    publicId: String,
    thumb: String,
    title: String,
    sourceUrl: String,
    sourcePlatform: String,
    bytes: Number,
    duration: Number,
  },
  opts,
);
export const Media = mongoose.model('Media', mediaSchema);

const postSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    accountId: { type: Schema.Types.ObjectId, ref: 'SocialAccount', required: true },
    mediaId: { type: Schema.Types.ObjectId, ref: 'Media' },
    caption: String,
    externalPostId: String,
    scheduledFor: Date,
    timezone: String,
    status: { type: String, enum: ['scheduled', 'publishing', 'published', 'failed', 'cancelled'], default: 'scheduled', index: true },
    error: String,
    postUrl: String,
    notified: { type: Boolean, default: false },
  },
  opts,
);
export const Post = mongoose.model('Post', postSchema);

/** Short-lived cache of search / profile results, referenced by callback buttons. */
const cacheSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, index: true },
  kind: String,
  payload: Schema.Types.Mixed,
  expiresAt: { type: Date, index: { expires: 0 } },
});
export const Cache = mongoose.model('Cache', cacheSchema);

const usageSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  month: { type: String, required: true }, // YYYY-MM
  shared: { type: Number, default: 0 },
  own: { type: Number, default: 0 },
});
usageSchema.index({ userId: 1, month: 1 }, { unique: true });
export const Usage = mongoose.model('Usage', usageSchema);
