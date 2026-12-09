import { pino } from 'pino';
import { env } from '../config/env.js';

export const log = pino({
  level: env.LOG_LEVEL,
  redact: ['*.apiKey', '*.token', '*.access_token', '*.refresh_token', '*.client_secret', '*.code_verifier', '*.accessEnc', '*.refreshEnc', '*.enc', 'req.headers.authorization'],
});
