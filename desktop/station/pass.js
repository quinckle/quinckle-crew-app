/**
 * Station passes — the station's copy of the backend's
 * src/services/station/station-pass.ts (same format, checked offline).
 * `<base64url(json)>.<base64url(hmac-sha256)>` signed with the venue's secret.
 */
const { createHmac, timingSafeEqual } = require('node:crypto');

function signPass(secret, pass) {
  const body = Buffer.from(JSON.stringify(pass)).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest().toString('base64url');
  return `${body}.${mac}`;
}

/** The pass in `token` if genuine, for this venue and unexpired; else null. */
function verifyPass(secret, token, restaurantId, now = Date.now()) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac || !secret) return null;
  const want = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const pass = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof pass.exp !== 'number' || pass.exp <= now) return null;
    if (restaurantId && pass.rid !== restaurantId) return null;
    return pass;
  } catch {
    return null;
  }
}

module.exports = { signPass, verifyPass };
