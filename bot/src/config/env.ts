import dns from 'node:dns';
import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  // Only the origin is used, so a pasted path like https://x.onrender.com/health or a trailing slash is harmless
  PUBLIC_URL: z.string().default('').transform((v) => {
    if (!v.trim()) return '';
    try { return new URL(v.trim()).origin; } catch { return v.trim().replace(/\/+$/, ''); }
  }),
  LOG_LEVEL: z.string().default('info'),
  TELEGRAM_BOT_TOKEN: z.string().min(10),
  TELEGRAM_WEBHOOK_SECRET: z.string().default(''),
  BOT_MODE: z.enum(['webhook', 'polling']).default('polling'),
  ADMIN_TELEGRAM_IDS: z.string().default(''),
  MONGODB_URI: z.string().min(10),
  // Optional comma-separated DNS resolvers (e.g. 8.8.8.8,1.1.1.1) for flaky SRV lookups of mongodb+srv:// hosts
  DNS_SERVERS: z.string().default(''),
  ENCRYPTION_KEY: z.string().min(32),
  DOWNLOAD_LINK_SECRET: z.string().min(16),
  BREVO_API_KEY: z.string().default(''),
  BREVO_SENDER_EMAIL: z.string().default(''),
  BREVO_SENDER_NAME: z.string().default('Rello'),
  OMKAR_SHARED_API_KEY: z.string().default(''),
  ALLOW_SHARED_OMKAR: bool,
  SHARED_OMKAR_MONTHLY_LIMIT: z.coerce.number().default(20),
  OMKAR_URL_TEMPLATE: z.string().default('https://{api}.omkar.cloud{endpoint}'),
  OMKAR_AUTH_HEADER: z.string().default('API-Key'),
  ZERNIO_OAUTH_CLIENT_ID: z.string().default(''),
  ZERNIO_OAUTH_CLIENT_SECRET: z.string().default(''),
  ZERNIO_API_BASE_URL: z.string().default('https://zernio.com/api/v1'),
  CLOUDINARY_CLOUD_NAME: z.string().default(''),
  CLOUDINARY_API_KEY: z.string().default(''),
  CLOUDINARY_API_SECRET: z.string().default(''),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = parsed.data;
export const adminIds = env.ADMIN_TELEGRAM_IDS.split(',').map((s) => s.trim()).filter(Boolean);

const dnsServers = env.DNS_SERVERS.split(',').map((x) => x.trim()).filter(Boolean);
if (dnsServers.length) dns.setServers(dnsServers);
