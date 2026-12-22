import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { deleteSecure, getSecure, setSecure } from '../services/secureKV';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { setCrewToken, setOn401Callback, crewAuth, crewDevice, crewStation } from '../services/api';
import type { StaffInfo, PairedDevice, DeviceVenue } from '../services/api';
import { setAuthNotice } from '../services/deviceSignals';
import { listenDevice } from '../services/deviceRealtime';
import { hasAnyCapability, hasCapability, type Capability } from '../constants/capabilities';
import { setRealtimeAuth, disconnectRealtime } from '../services/realtime';
import { heartbeatCrewPushToken, registerCrewPushNotifications } from '../services/pushNotifications';
import { setSinkContext, stopPrintSink } from '../services/printSink';
import { syncStationHost } from '../services/stationHost';
import {
  clearDevicePass, clearStationPass, endOfflineSignIn, refreshDevicePass, refreshStationPass, setOfflineStaffPass,
  stationServing, subscribeStation, type StationPass,
} from '../services/station';
import { startStationLink } from '../services/stationLink';
import { subscribeConnectivity, getConnectivity } from '../stores/connectivity';

type Role = 'staff' | 'cook' | null;

interface AuthContextType {
  role: Role;
  staffInfo: StaffInfo | null;
  crewToken: string | null;
  isRestoring: boolean;
  login: (role: Role, token?: string, staff?: StaffInfo) => void;
  logout: () => void;
  setPhotoUrl: (url: string) => void;
  /** Switch between the (staff) and (cook) stacks without re-authenticating. */
  switchRole: (nextRole: 'staff' | 'cook') => void;
  /** Effective capabilities; `undefined` = unknown (older backend / restored session). */
  capabilities: string[] | undefined;
  /** UX gate only — the server enforces independently. Unknown answers yes. */
  can: (capability: Capability) => boolean;
  canAny: (capabilities: Capability[]) => boolean;

  // ── Device sign-in ──
  /** The venue device this app is paired as, or null (phone + OTP login). */
  device: PairedDevice | null;
  venue: DeviceVenue | null;
  deviceToken: string | null;
  /** Shared device showing the staff list; the last session stays alive underneath for printing. */
  locked: boolean;
  /** Save a freshly paired device and go to its lock screen. */
  pairDevice: (deviceToken: string, device: PairedDevice, venue: DeviceVenue, opts?: { goToLock?: boolean }) => Promise<void>;
  /** Hand a shared device to the next person (auto-lock, Switch staff). */
  lock: () => void;
  /** Forget the pairing on this device (it was removed, or "use a different account"). */
  forgetDevice: (notice?: string) => void;
  /**
   * Signed in at the main station with a PIN while the internet is down. The
   * cloud sign-in follows by itself once the internet is back.
   */
  loginThroughStation: (role: 'staff' | 'cook', staff: StaffInfo, pin: string, pass: { pass: string; expiresAt: string }, via: StationPass) => Promise<void>;
  /** True until that cloud sign-in has happened. */
  signedInOffline: boolean;
}

// SecureStore keeps the JWT in the iOS Keychain / Android Keystore — readable
// only by this app and not extractable from a routine adb backup. The
// staffInfo blob (name, photo URL, restaurantId) is non-sensitive and stays
// in AsyncStorage so we don't bump up against SecureStore's 2 KB key limit.
// SECURITY_AUDIT.md SEC-7.
const TOKEN_KEY = 'crewToken';
const STAFF_KEY = 'quinckle_crew_staff';
const LEGACY_KEY = 'quinckle_crew_auth'; // pre-SEC-7 AsyncStorage blob
// Device sign-in: the device secret is a credential (SecureStore); what it is
// and whether it is locked are not (AsyncStorage).
const DEVICE_TOKEN_KEY = 'crewDeviceToken';
const DEVICE_KEY = 'quinckle_crew_device';
const LOCKED_KEY = 'quinckle_crew_locked';

interface SavedDevice { token: string; device: PairedDevice; venue: DeviceVenue; locked: boolean }

async function loadDevice(): Promise<SavedDevice | null> {
  try {
    const [token, raw, locked] = await Promise.all([
      getSecure(DEVICE_TOKEN_KEY),
      AsyncStorage.getItem(DEVICE_KEY),
      AsyncStorage.getItem(LOCKED_KEY),
    ]);
    if (!token || !raw) return null;
    const { device, venue } = JSON.parse(raw) as { device: PairedDevice; venue: DeviceVenue };
    return { token, device, venue, locked: locked === '1' };
  } catch { return null; }
}

async function saveDevice(token: string, device: PairedDevice, venue: DeviceVenue): Promise<void> {
  await setSecure(DEVICE_TOKEN_KEY, token);
  await AsyncStorage.setItem(DEVICE_KEY, JSON.stringify({ device, venue }));
}

async function clearDevice(): Promise<void> {
  await Promise.all([
    deleteSecure(DEVICE_TOKEN_KEY).catch(() => {}),
    AsyncStorage.removeItem(DEVICE_KEY).catch(() => {}),
    AsyncStorage.removeItem(LOCKED_KEY).catch(() => {}),
  ]);
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface Persisted {
  role: Role;
  crewToken: string | null;
  staffInfo: StaffInfo | null;
}

async function loadPersisted(): Promise<Persisted | null> {
  try {
    const [token, staffRaw] = await Promise.all([
      getSecure(TOKEN_KEY),
      AsyncStorage.getItem(STAFF_KEY),
    ]);
    if (token && staffRaw) {
      const staff = JSON.parse(staffRaw) as { role: Role; staffInfo: StaffInfo | null };
      return { crewToken: token, role: staff.role, staffInfo: staff.staffInfo };
    }

    // One-time migration from the legacy AsyncStorage blob so existing
    // installs don't get logged out by this rollout. Cleared after migrate.
    const legacy = await AsyncStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (parsed?.crewToken && parsed?.role) {
        await setSecure(TOKEN_KEY, parsed.crewToken);
        await AsyncStorage.setItem(STAFF_KEY, JSON.stringify({
          role: parsed.role,
          staffInfo: parsed.staffInfo ?? null,
        }));
        await AsyncStorage.removeItem(LEGACY_KEY);
        return {
          crewToken: parsed.crewToken,
          role: parsed.role,
          staffInfo: parsed.staffInfo ?? null,
        };
      }
    }
  } catch { /* fall through — user just signs in again */ }
  return null;
}

async function persist(role: Role, token: string | null, staffInfo: StaffInfo | null): Promise<void> {
  try {
    if (token) await setSecure(TOKEN_KEY, token);
    else await deleteSecure(TOKEN_KEY);
    await AsyncStorage.setItem(STAFF_KEY, JSON.stringify({ role, staffInfo }));
  } catch { /* non-fatal; in-memory state still works for this session */ }
}

async function clearPersisted(): Promise<void> {
  try {
    await Promise.all([
      deleteSecure(TOKEN_KEY).catch(() => {}),
      AsyncStorage.removeItem(STAFF_KEY).catch(() => {}),
      AsyncStorage.removeItem(LEGACY_KEY).catch(() => {}),
    ]);
  } catch { /* non-fatal */ }
}

/**
 * How long launch waits for the saved login. On some cheap POS terminals the
 * Android Keystore behind SecureStore never answers (seen at Bong Boutique,
 * 2026-12-05: frozen on the splash until app data was cleared). Past this the
 * app carries on as signed out: a login screen beats a dead splash.
 */
const RESTORE_TIMEOUT_MS = 3000;

function loadPersistedWithTimeout(): Promise<[Persisted | null, SavedDevice | null]> {
  return Promise.race([
    Promise.all([loadPersisted(), loadDevice()]),
    new Promise<[null, null]>(resolve => setTimeout(() => resolve([null, null]), RESTORE_TIMEOUT_MS)),
  ]);
}

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [role, setRole] = useState<Role>(null);
  const [staffInfo, setStaffInfo] = useState<StaffInfo | null>(null);
  const [crewToken, setCrewTokenState] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(true);
  const [device, setDevice] = useState<PairedDevice | null>(null);
  const [venue, setVenue] = useState<DeviceVenue | null>(null);
  const [deviceToken, setDeviceToken] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  // The 401 callback is registered once; read live values through refs.
  const live = useRef({ device, venue, deviceToken, staffInfo, role });
  live.current = { device, venue, deviceToken, staffInfo, role };
  /** The PIN typed at the station, kept in memory until the cloud sign-in catches up. */
  const offlinePin = useRef<{ staffId: string; pin: string } | null>(null);
  const [signedInOffline, setSignedInOffline] = useState(false);

  useEffect(() => {
    let settled = false;
    loadPersistedWithTimeout()
      .then(([saved, savedDevice]) => {
        if (settled) return;
        if (savedDevice) {
          setDevice(savedDevice.device);
          setVenue(savedDevice.venue);
          setDeviceToken(savedDevice.token);
          // A shared device always comes back to its lock screen after a restart.
          setLocked(savedDevice.device.kind !== 'KITCHEN'
            && (savedDevice.locked || (savedDevice.device.kind !== 'PERSONAL' && !saved?.crewToken)));
          // A Kitchen device has no person: drop a sign-in left from an older app version.
          if (savedDevice.device.kind === 'KITCHEN') { void clearPersisted(); return; }
        }
        if (!saved?.crewToken || !saved.role) return;
        setRole(saved.role);
        setCrewTokenState(saved.crewToken);
        setCrewToken(saved.crewToken);
        if (saved.staffInfo) setStaffInfo(saved.staffInfo);
        if (saved.staffInfo?.id) {
          setRealtimeAuth(saved.crewToken, `crew:${saved.staffInfo.id}`);
        }
        // Let the background print sink know we're signed in + which restaurant,
        // so its foreground-service drain can run + stamp KOTs with the venue.
        setSinkContext({ authed: true, restaurantName: saved.staffInfo?.restaurantName ?? '' });
      })
      .finally(() => { settled = true; setIsRestoring(false); });
  }, []);

  useEffect(() => {
    if (!crewToken || !staffInfo?.id) return;

    registerCrewPushNotifications().catch(err => {
      console.warn('[push] token registration failed', err);
    });

    const interval = setInterval(() => {
      void heartbeatCrewPushToken();
    }, 2 * 60_000);

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void heartbeatCrewPushToken(true);
      }
    });

    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [crewToken, staffInfo?.id]);

  const login = (selectedRole: Role, token?: string, staff?: StaffInfo) => {
    setRole(selectedRole);
    if (token) {
      // A real cloud session now: the station sign-in (if any) is done.
      endOfflineSignIn();
      offlinePin.current = null;
      setSignedInOffline(false);
      setCrewTokenState(token);
      setCrewToken(token);
      if (staff?.id) {
        setRealtimeAuth(token, `crew:${staff.id}`);
      }
    }
    if (staff) setStaffInfo(staff);
    setSinkContext({ authed: true, restaurantName: staff?.restaurantName ?? '' });
    void persist(selectedRole, token ?? null, staff ?? null);
    setLocked(false);
    void AsyncStorage.removeItem(LOCKED_KEY).catch(() => {});
  };

  /**
   * Move a staffer between the (staff) and (cook) stacks without re-authenticating.
   *
   * Deliberately NOT `login(nextRole)`: login() forwards `token ?? null` to
   * persist(), and a null token DELETES the SecureStore entry — switching
   * stacks that way would silently sign the user out on next launch.
   */
  const switchRole = (nextRole: Exclude<Role, null>) => {
    setRole(nextRole);
    void persist(nextRole, crewToken, staffInfo);
    router.replace(nextRole === 'cook' ? '/(cook)' : '/(staff)');
  };

  /**
   * PIN checked by the main station: this person works through the PC until
   * the internet is back. The cloud token underneath still belongs to the
   * previous person, so nothing is saved (a restart comes back to the lock
   * screen) and the PIN is kept in memory only, to sign in to the cloud later.
   */
  const loginThroughStation = async (
    selectedRole: 'staff' | 'cook', staff: StaffInfo, pin: string, pass: { pass: string; expiresAt: string }, via: StationPass,
  ) => {
    await setOfflineStaffPass(pass.pass, pass.expiresAt, via);
    offlinePin.current = { staffId: staff.id, pin };
    setSignedInOffline(true);
    setRole(selectedRole);
    setStaffInfo(staff);
    setSinkContext({ authed: true, restaurantName: staff.restaurantName ?? '' });
    setLocked(false);
  };

  /** Drop the signed-in person but keep the device paired (and its printing). */
  const endSession = (goTo: '/lock' | '/login') => {
    offlinePin.current = null;
    setSignedInOffline(false);
    disconnectRealtime();
    void clearStationPass();
    setRole(null);
    setStaffInfo(null);
    setCrewTokenState(null);
    setCrewToken(null);
    void clearPersisted();
    setLocked(false);
    void AsyncStorage.removeItem(LOCKED_KEY).catch(() => {});
    router.replace(goTo);
  };

  const pairDevice = async (token: string, d: PairedDevice, v: DeviceVenue, opts?: { goToLock?: boolean }) => {
    await saveDevice(token, d, v);
    setDeviceToken(token);
    setDevice(d);
    setVenue(v);
    live.current = { ...live.current, device: d, venue: v, deviceToken: token };
    if (opts?.goToLock !== false) router.replace(d.kind === 'KITCHEN' ? '/kitchen' : '/lock');
  };

  // Shared devices only: show the staff list, keep the session alive underneath
  // so the background print sink and realtime keep working until the next
  // person signs in (their sign-in replaces this session on the server).
  const lock = () => {
    const kind = live.current.device?.kind;
    if (!kind || kind === 'PERSONAL' || kind === 'KITCHEN') return;
    setLocked(true);
    void AsyncStorage.setItem(LOCKED_KEY, '1').catch(() => {});
    router.replace('/lock');
  };

  const forgetDevice = (notice?: string) => {
    if (notice) setAuthNotice(notice);
    void clearDevicePass();
    setDevice(null);
    setVenue(null);
    setDeviceToken(null);
    void clearDevice();
    logoutToLogin();
  };

  // Sign out. On a paired device this ends the person's session on the server
  // too and goes back to the lock screen; without a device it is the old logout.
  const logout = () => {
    const { device: d, deviceToken: t } = live.current;
    if (d && t) {
      void crewDevice.signOut(t).catch(() => {});
      setSinkContext({ authed: false });
      void stopPrintSink();
      endSession('/lock');
      return;
    }
    logoutToLogin();
  };

  const logoutToLogin = () => {
    offlinePin.current = null;
    setSignedInOffline(false);
    disconnectRealtime();
    void clearStationPass();
    // Signal the print sink to shut down its foreground service + notification.
    setSinkContext({ authed: false });
    void stopPrintSink();
    setRole(null);
    setStaffInfo(null);
    setCrewTokenState(null);
    setCrewToken(null);
    void clearPersisted();
    // Replace the entire navigation stack with the login screen so the user
    // cannot swipe back into an authenticated route after logging out.
    router.replace('/login');
  };

  const setPhotoUrl = (url: string) => {
    setStaffInfo(prev => {
      const next = prev ? { ...prev, photoUrl: url } : prev;
      if (next) void AsyncStorage.setItem(STAFF_KEY, JSON.stringify({ role, staffInfo: next })).catch(() => {});
      return next;
    });
  };

  // Crew desktop: tell the Electron shell who this PC is, so it can act as the
  // venue's main station when the owner has chosen it (desktop/STATION.md).
  useEffect(() => {
    syncStationHost(deviceToken, venue?.id ?? null);
  }, [deviceToken, venue?.id]);

  // Every signed-in device: keep a pass for the main station, so billing can
  // carry on over the Wi-Fi when the internet drops (services/station.ts).
  // Refreshed on sign-in, every few hours, and when the internet comes back.
  const passRestaurantId = staffInfo?.restaurantId ?? null;
  useEffect(() => {
    if ((!crewToken && !signedInOffline) || !passRestaurantId) return;
    const refresh = async (force = false) => {
      if (crewToken) await refreshStationPass(passRestaurantId, () => crewStation.pass(), force);
    };
    void refresh(true);
    let wasOnline = getConnectivity().online;
    const unsub = subscribeConnectivity(() => {
      const online = getConnectivity().online;
      if (online && !wasOnline) void refresh(true);
      wasOnline = online;
    });
    const timer = setInterval(() => { if (getConnectivity().online) void refresh(); }, 30 * 60_000);
    const unlink = startStationLink(() => refresh(true));
    return () => { unsub(); clearInterval(timer); unlink(); };
  }, [crewToken, passRestaurantId, signedInOffline]);

  // A paired shared device keeps a pass of its own, so its lock screen can
  // sign people in through the main station when the internet is down.
  const deviceKind = device?.kind;
  useEffect(() => {
    if (!deviceToken || !venue?.id || !deviceKind || deviceKind === 'KITCHEN') return;
    const refresh = (force = false) => refreshDevicePass(venue.id, () => crewDevice.stationPass(deviceToken), force);
    void refresh();
    let wasOnline = getConnectivity().online;
    const unsub = subscribeConnectivity(() => {
      const online = getConnectivity().online;
      if (online && !wasOnline) void refresh(true);
      wasOnline = online;
    });
    const timer = setInterval(() => { if (getConnectivity().online) void refresh(); }, 6 * 60 * 60_000);
    return () => { unsub(); clearInterval(timer); };
  }, [deviceToken, venue?.id, deviceKind]);

  // Signed in at the station: once the internet is back, sign the same person
  // in to the cloud with the PIN they typed, so the rest of the app (and the
  // next refresh) is theirs. A changed PIN or removed person goes to the lock
  // screen instead.
  useEffect(() => {
    if (!signedInOffline || !deviceToken) return;
    let trying = false;
    const attempt = async () => {
      const held = offlinePin.current;
      if (trying || !held || !getConnectivity().online) return;
      trying = true;
      try {
        const { crewToken: token, staff } = await crewDevice.signIn(deviceToken, held.staffId, held.pin);
        if (offlinePin.current !== held) return; // someone else signed in meanwhile
        login(live.current.role ?? 'staff', token, staff);
      } catch (e: any) {
        if (offlinePin.current !== held) return;
        if (e?.code && e.code !== 'USE_CLOUD') {
          setAuthNotice('The internet is back. Please sign in again.');
          endSession('/lock');
        }
        // No code: still no internet. The next change tries again.
      } finally {
        trying = false;
      }
    };
    void attempt();
    const offNet = subscribeConnectivity(() => { void attempt(); });
    const offStation = subscribeStation(() => { if (!stationServing()) void attempt(); });
    return () => { offNet(); offStation(); };
  }, [signedInOffline, deviceToken]);

  // Device sign-in, live: removed / signed out / settings changed arrive as
  // pushes on this device's own channel (no polling). On reconnect we check
  // once, since Ably's rewind only covers the last couple of minutes.
  useEffect(() => {
    if (!device || !deviceToken || !venue) return;
    const stop = listenDevice(
      deviceToken,
      device.id,
      venue.id,
      (e) => {
        const current = live.current.staffInfo;
        if (e.name === 'revoked') {
          forgetDevice(`This device was removed from ${live.current.venue?.name ?? 'the venue'}.`);
        } else if (e.name === 'signed_out') {
          // Rewind can replay an older sign-out: act only if it was this person.
          if (current && e.data.staffId === current.id) {
            setAuthNotice('You were signed out of this device.');
            endSession('/lock');
          }
        } else if (e.name === 'staff_removed') {
          if (current && e.data.staffId === current.id) {
            setAuthNotice(`${current.name} no longer has access.`);
            endSession('/lock');
          }
        } else if (e.name === 'updated') {
          const d = live.current.device;
          if (!d) return;
          const next = { ...d, ...(e.data.name ? { name: e.data.name } : {}), ...(e.data.autoLock ? { autoLock: e.data.autoLock as PairedDevice['autoLock'] } : {}) };
          setDevice(next);
          void saveDevice(deviceToken, next, venue).catch(() => {});
        }
      },
      () => {
        // Back online after a gap: one check each. A removed device or person
        // gets a 401 here, which the 401 handler turns into the right screen.
        void crewDevice.me(deviceToken).catch((err: any) => {
          if (err?.code === 'DEVICE_REVOKED') forgetDevice(`This device was removed from ${live.current.venue?.name ?? 'the venue'}.`);
        });
        if (live.current.staffInfo) void crewAuth.getProfile().catch(() => {});
      },
    );
    return stop;
    // Listen per paired device; handlers read live values through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id, deviceToken, venue?.id]);

  // Wire 401 → auto-logout, with the reason when the server gives one.
  useEffect(() => {
    setOn401Callback((code?: string) => {
      const { device: d, venue: v, staffInfo: s } = live.current;
      if (code === 'DEVICE_REVOKED') {
        forgetDevice(`This device was removed from ${v?.name ?? 'the venue'}.`);
      } else if (d && !s) {
        return; // nobody signed in (the counter PC printing on its own pass)
      } else if (d?.kind === 'KITCHEN') {
        return; // its pass ran out; the kitchen screen asks for a new one itself
      } else if (code === 'SIGNED_OUT' && d) {
        setAuthNotice('You were signed out of this device.');
        endSession('/lock');
      } else if (code === 'STAFF_REMOVED') {
        setAuthNotice(`${s?.name ?? 'This staff member'} no longer has access.`);
        if (d) endSession('/lock'); else logoutToLogin();
      } else if (d) {
        endSession('/lock');
      } else {
        logoutToLogin();
      }
    });
    // Registered once on purpose: live values come through `live` (a ref).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Crew tokens live 30 days, so a partner granting or revoking a capability
  // would otherwise not reach this device until the next login. Re-fetch the
  // profile on sign-in and whenever the app returns to the foreground, and
  // fold the fresh list into staffInfo.
  useEffect(() => {
    if (!crewToken || !staffInfo?.id) return;

    const refresh = async () => {
      try {
        const profile = (await crewAuth.getProfile())?.data;
        const next = profile?.capabilities;
        if (!Array.isArray(next)) return;
        setStaffInfo(prev => {
          if (!prev) return prev;
          // Compare EVERY field this refresh can change, not just capabilities.
          // Checking capabilities alone meant a staffer whose permissions hadn't
          // moved kept a stale designation and banner colour forever — which is
          // exactly the common case, since the migration backfilled capabilities
          // to what they already had. The colour only appeared on a fresh login.
          const capsSame =
            Array.isArray(prev.capabilities) &&
            prev.capabilities.length === next.length &&
            prev.capabilities.every(c => next.includes(c));
          const designationSame = (profile.designation ?? null) === (prev.designation ?? null);
          const colorSame = (profile.designationColor ?? null) === (prev.designationColor ?? null);
          if (capsSame && designationSame && colorSame) return prev;
          const updated = {
            ...prev,
            capabilities: next,
            designation: profile.designation ?? prev.designation,
            designationColor: profile.designationColor ?? prev.designationColor,
          };
          void AsyncStorage.setItem(STAFF_KEY, JSON.stringify({ role, staffInfo: updated })).catch(() => {});
          return updated;
        });
      } catch {
        // Offline or an older backend — keep whatever we already had rather
        // than blanking the drawer mid-shift.
      }
    };

    void refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => sub.remove();
  }, [crewToken, staffInfo?.id, role]);

  const capabilities = staffInfo?.capabilities;
  const can = (capability: Capability) => hasCapability(capabilities, capability);
  const canAny = (wanted: Capability[]) => hasAnyCapability(capabilities, wanted);

  return (
    <AuthContext.Provider value={{
      role, staffInfo, crewToken, isRestoring, login, logout, setPhotoUrl,
      switchRole, capabilities, can, canAny,
      device, venue, deviceToken, locked, pairDevice, lock, forgetDevice,
      loginThroughStation, signedInOffline,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
