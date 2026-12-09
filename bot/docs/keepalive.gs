// Google Apps Script (script.google.com) keep-alive for the Render free tier.
// 1. New project, paste this, set RENDER_URL.
// 2. Triggers (clock icon) -> Add trigger -> keepAlive -> Time-driven -> Every 5 minutes.
const RENDER_URL = 'https://YOUR-SERVICE.onrender.com';

function keepAlive() {
  try {
    const res = UrlFetchApp.fetch(RENDER_URL + '/health', { muteHttpExceptions: true });
    console.log('ping', res.getResponseCode());
  } catch (e) {
    console.error('ping failed', e);
  }
}
