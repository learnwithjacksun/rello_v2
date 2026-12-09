import { env } from '../config/env.js';

export async function sendOtpEmail(to: string, code: string): Promise<void> {
  if (!env.BREVO_API_KEY) throw new Error('BREVO_API_KEY is not set');
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: env.BREVO_SENDER_EMAIL, name: env.BREVO_SENDER_NAME },
      to: [{ email: to }],
      subject: `Your Rello code: ${code}`,
      htmlContent: `<p>Your Rello verification code is <b style="font-size:20px">${code}</b>.</p><p>It expires in 10 minutes. If you didn't request it, ignore this email.</p>`,
    }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
