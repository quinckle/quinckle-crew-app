/**
 * The lock screen without internet (STATION.md §11). A paired device shows its
 * own pass (role DEVICE); the station lists the venue's staff from its mirror
 * and checks the PIN against the same one-way hash the cloud keeps. A right
 * PIN gets that person a station pass for the rest of the outage, so their
 * orders and payments carry their name.
 *
 * Same rules as the cloud: 5 wrong PINs lock that person out for 15 minutes.
 *
 * The main station itself (its pass says `main`) shows no names: a manager
 * types their PIN alone and the PC finds who it is (`managerSignIn`). Wrong
 * tries there count per device.
 */
const { scrypt, timingSafeEqual } = require('node:crypto');
const { signPass } = require('./pass');
const { BillingError } = require('./billing');

const KEYLEN = 32; // the backend's SCRYPT_KEYLEN
const MAX_FAILS = 5;
const LOCKOUT_MS = 15 * 60_000;
/** Long enough for any outage shift; the cloud sign-in replaces it once back. */
const OFFLINE_PASS_MS = 24 * 60 * 60_000;

const scryptAsync = (pin, salt) => new Promise((resolve, reject) => {
  scrypt(pin, salt, KEYLEN, (err, key) => (err ? reject(err) : resolve(key)));
});

/** The backend's verifyPin: `scrypt$<saltB64>$<hashB64>`, constant time. */
async function verifyPin(pin, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[2], 'base64');
    if (expected.length !== KEYLEN) return false;
    const actual = await scryptAsync(pin, Buffer.from(parts[1], 'base64'));
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** The cloud's crewUser role: the app knows CHEF, ADMIN and STEWARD. */
const appRole = (role) => (role === 'CHEF' ? 'CHEF' : role === 'ADMIN' ? 'ADMIN' : 'STEWARD');

/**
 * @param {{ store: { get(key: string): any }, now?: () => number }} ctx
 */
function createLock({ store, now = Date.now }) {
  const fails = new Map(); // staffId → { count, until }

  const snapshot = () => store.get('snapshot')?.value ?? null;
  /** Who this device may show: everyone, or a personal phone's owner. */
  const visible = (pass) => {
    const all = snapshot()?.staff ?? [];
    return pass.kind === 'PERSONAL' && pass.own ? all.filter((s) => s.id === pass.own) : all;
  };

  function roster(pass) {
    if (!snapshot()) throw new BillingError('NO_SNAPSHOT', 503);
    if (pass.main) return { staff: [] }; // a PIN pad, no names
    return {
      staff: visible(pass).map((s) => ({
        id: s.id, name: s.name, role: s.role, designation: s.designation ?? null,
        designationColor: s.designationColor ?? null, photoUrl: s.photoUrl ?? null, hasPin: !!s.pinHash,
      })),
    };
  }

  async function signIn(pass, body, { secret, restaurantId }) {
    const snap = snapshot();
    if (!snap) throw new BillingError('NO_SNAPSHOT', 503);
    const staffId = String(body?.staffId ?? '');
    const pin = body?.pin;
    if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) throw new BillingError('INVALID_PIN_FORMAT');
    if (pass.main) throw new BillingError('MANAGER_PIN_ONLY', 403);
    if (pass.kind === 'PERSONAL' && pass.own && pass.own !== staffId) throw new BillingError('NOT_THIS_DEVICE', 403);
    const staff = visible(pass).find((s) => s.id === staffId);
    if (!staff) throw new BillingError('STAFF_NOT_FOUND', 404);
    if (!staff.pinHash) throw new BillingError('NO_PIN', 409);

    checkLock(staffId);
    if (!(await verifyPin(pin, staff.pinHash))) failed(staffId);
    fails.delete(staffId);
    return passFor(staff, pass, { secret, restaurantId });
  }

  function checkLock(key) {
    const f = fails.get(key);
    if (f && f.until > now()) throw new BillingError('PIN_LOCKED_OUT', 423);
  }
  function failed(key) {
    const f = fails.get(key);
    const count = (f && f.until <= now() && f.count >= MAX_FAILS ? 0 : f?.count ?? 0) + 1;
    const locked = count >= MAX_FAILS;
    fails.set(key, { count, until: locked ? now() + LOCKOUT_MS : 0 });
    throw new BillingError(locked ? 'PIN_LOCKED_OUT' : 'INVALID_PIN', locked ? 423 : 401);
  }

  /** The main station: a manager's PIN alone says who it is. */
  async function managerSignIn(pass, body, { secret, restaurantId }) {
    const snap = snapshot();
    if (!snap) throw new BillingError('NO_SNAPSHOT', 503);
    if (!pass.main) throw new BillingError('NOT_MAIN_STATION', 403);
    const pin = body?.pin;
    if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) throw new BillingError('INVALID_PIN_FORMAT');
    const key = `device:${pass.sid}`;
    checkLock(key);
    const managers = (snap.staff ?? []).filter((s) => s.manager && s.pinHash);
    const matches = [];
    for (const m of managers) if (await verifyPin(pin, m.pinHash)) matches.push(m);
    if (matches.length === 0) failed(key);
    if (matches.length > 1) throw new BillingError('PIN_SHARED', 409);
    fails.delete(key);
    return passFor(matches[0], pass, { secret, restaurantId });
  }

  function passFor(staff, pass, { secret, restaurantId }) {
    const snap = snapshot();
    const at = now();
    const exp = at + OFFLINE_PASS_MS;
    return {
      pass: signPass(secret, { rid: restaurantId, sid: staff.id, name: staff.name, role: staff.role, iat: at, exp, via: pass.sid }),
      expiresAt: new Date(exp).toISOString(),
      user: {
        id: staff.id, name: staff.name, phone: staff.phone ?? '', role: appRole(staff.role),
        restaurant_id: restaurantId, restaurant_name: snap.restaurant?.name ?? '',
        photo_url: staff.photoUrl ?? null, capabilities: staff.capabilities ?? [],
        designation: staff.designation ?? null, designationColor: staff.designationColor ?? null,
      },
    };
  }

  return { roster, signIn, managerSignIn };
}

/** The snapshot as devices may see it: never the PIN hashes. */
function publicSnapshot(value) {
  if (!value || !Array.isArray(value.staff)) return value;
  return { ...value, staff: value.staff.map(({ pinHash, phone, manager, ...rest }) => rest) };
}

module.exports = { createLock, publicSnapshot, verifyPin, OFFLINE_PASS_MS };
