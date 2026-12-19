// Realtime layer for the crew app — pure Ably push, no polling.
//
// Key design: one Ably Realtime connection per unique channel name, shared
// across all subscribeChannel calls on that channel. This means:
//
//   7 × subscribeChannel(`waiter:${id}`, ...) → 1 Ably connection
//   3 × subscribeChannel(`kitchen:${id}`, ...) → 1 Ably connection
//
// Without this pool, each call opened its own connection, burning through
// Ably's free-tier 200-connection limit at ~12 connections per open screen.

import { API_BASE_URL } from '../constants/env';
import { httpFetch } from './httpClient';
import { reportRealtimeState } from '../stores/connectivity';

let _crewToken: string | null = null;
let _clientId: string | null = null;

export function setRealtimeAuth(crewToken: string | null, clientId: string | null): void {
	_crewToken = crewToken;
	_clientId = clientId;
}

async function fetchTokenRequest(channel: string): Promise<unknown> {
	if (!_crewToken || !_clientId) throw new Error('REALTIME_NOT_AUTHED');
	const res = await httpFetch(`${API_BASE_URL}/api/v1/realtime/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${_crewToken}` },
		body: JSON.stringify({ channel, clientId: _clientId }),
	});
	if (!res.ok) throw new Error(`REALTIME_TOKEN_${res.status}`);
	const body = await res.json();
	return body?.data?.tokenRequest ?? body?.tokenRequest;
}

async function loadAbly(): Promise<any> {
	try {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		return require('ably');
	} catch {
		return null;
	}
}

// ── Connection state tracking ────────────────────────────────────────────────

type ConnHandler = (connected: boolean) => void;
const connHandlers = new Map<string, Set<ConnHandler>>();
const connStates = new Map<string, boolean>();

/**
 * Watch Ably connection state for a specific channel.
 * Handler is called immediately with the current known state (if any),
 * then on every subsequent state change. Returns an unsubscribe function.
 */
export function watchConnection(channelName: string, handler: ConnHandler): () => void {
	if (stationLink) {
		if (!connHandlers.has(channelName)) connHandlers.set(channelName, new Set());
		connHandlers.get(channelName)!.add(handler);
		handler(true);
		return () => { connHandlers.get(channelName)?.delete(handler); };
	}
	if (!connHandlers.has(channelName)) connHandlers.set(channelName, new Set());
	connHandlers.get(channelName)!.add(handler);
	if (connStates.has(channelName)) handler(connStates.get(channelName)!);
	return () => { connHandlers.get(channelName)?.delete(handler); };
}

// ── Main station ─────────────────────────────────────────────────────────────
// While the venue's PC is the till (services/stationLink.ts), its live events
// come over the Wi-Fi and reach the same handlers under the same names, so
// screens do not know the difference.

const handlers = new Map<string, Map<string, Set<(data: any) => void>>>();
let stationLink = false;

/** `kind` is the channel's first part: waiter, kitchen or partner. */
export function dispatchStationEvent(kind: string, eventName: string, data: unknown): void {
	for (const [channelName, events] of handlers) {
		if (!channelName.startsWith(`${kind}:`)) continue;
		for (const h of [...(events.get(eventName) ?? [])]) {
			try { h(data); } catch (err) { console.warn(`[realtime] ${channelName}/${eventName} handler failed`, err); }
		}
	}
}

/**
 * The till moved to the PC or back. Screens see it as a dropped and restored
 * connection, which makes them reload from whichever side has the truth now.
 */
export function setStationLink(on: boolean): void {
	if (on === stationLink) return;
	stationLink = on;
	for (const [channelName, set] of connHandlers) {
		const up = on || connStates.get(channelName) === true;
		for (const h of [...set]) { h(false); if (up) h(true); }
	}
}

// ── Shared channel pool ──────────────────────────────────────────────────────

interface PoolEntry {
	client: any;     // Ably.Realtime instance
	channel: any;    // Ably channel object
	refCount: number; // active subscription count; client closes when 0
}

const pool = new Map<string, PoolEntry>();
// In-flight connection promises so concurrent subscribes wait rather than
// each starting their own connection.
const poolInit = new Map<string, Promise<PoolEntry | null>>();
// Pending close timers — give React a grace period to reclaim a connection on
// a fast remount / tab switch instead of tearing it down and rebuilding it.
const closeTimers = new Map<string, ReturnType<typeof setTimeout>>();

async function getOrCreateEntry(channelName: string): Promise<PoolEntry | null> {
	// Already connected — return immediately
	const existing = pool.get(channelName);
	if (existing) return existing;

	// Another call already started connecting — wait for it
	const inflight = poolInit.get(channelName);
	if (inflight) return inflight;

	const promise = (async (): Promise<PoolEntry | null> => {
		try {
			const Ably = await loadAbly();
			if (!Ably) return null;
			const Realtime = Ably.Realtime ?? Ably.default?.Realtime;
			if (!Realtime) return null;

			// Use authCallback exclusively — Ably will invoke it on first connection
			// to fetch a TokenRequest and exchange it for a real token, and again
			// whenever the token nears expiry. Previously we also passed
			// `token: tokenRequest` which is invalid (a TokenRequest is not a Token)
			// and broke long-running subscriptions silently.
			const client = new Realtime({
				authCallback: (_data: any, cb: (err: Error | null, t: unknown) => void) => {
					fetchTokenRequest(channelName)
						.then((t) => cb(null, t))
						.catch((err) => {
							console.warn(`[realtime] ${channelName} token fetch failed`, err);
							cb(err as Error, null);
						});
				},
			});

			// Surface connection health to watchers + log for in-dev diagnostics
			client.connection.on((stateChange: any) => {
				const connected = stateChange.current === 'connected';
				connStates.set(channelName, connected);
				if (!stationLink) connHandlers.get(channelName)?.forEach(h => h(connected));
				reportRealtimeState(stateChange.current);
				if (__DEV__) {
					console.log(`[realtime] ${channelName} → ${stateChange.current}${stateChange.reason ? ` (${stateChange.reason.message})` : ''}`);
				}
			});

			const channel = client.channels.get(channelName);
			const entry: PoolEntry = { client, channel, refCount: 0 };
			pool.set(channelName, entry);
			return entry;
		} catch (err) {
			console.warn(`[realtime] ${channelName} setup failed`, err);
			return null;
		} finally {
			poolInit.delete(channelName);
		}
	})();

	poolInit.set(channelName, promise);
	return promise;
}

function releaseEntry(channelName: string, entry: PoolEntry): void {
	entry.refCount -= 1;
	if (entry.refCount <= 0) {
		// Grace period: wait before closing so a React re-mount (strict mode,
		// fast re-renders, tab switches) can reclaim the connection instead of
		// tearing it down and immediately rebuilding it.
		const existing = closeTimers.get(channelName);
		if (existing) clearTimeout(existing);
		closeTimers.set(channelName, setTimeout(() => {
			closeTimers.delete(channelName);
			if (entry.refCount <= 0) {
				pool.delete(channelName);
				try { entry.client?.close?.(); } catch { /* non-fatal */ }
			}
		}, 2000));
	}
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Subscribe to a single event on a channel.
 *
 * Reuses a shared Ably connection for the channel — calling this 7 times on
 * `waiter:xxx` still opens only 1 connection.
 *
 * Returns an unsubscribe function. Call it in useEffect cleanup.
 */
export function subscribeChannel(
	channelName: string,
	eventName: string,
	handler: (data: any) => void,
): () => void {
	// Cleanup fn set by the async block once the subscription is live.
	// If the component unmounts before async completes, isCancelled = true
	// and the async block calls cleanupFn itself.
	let isCancelled = false;
	let cleanupFn: (() => void) | null = null;

	if (!handlers.has(channelName)) handlers.set(channelName, new Map());
	const byEvent = handlers.get(channelName)!;
	if (!byEvent.has(eventName)) byEvent.set(eventName, new Set());
	// A wrapper, so subscribing the same function twice keeps two entries.
	const local = (data: any) => handler(data);
	byEvent.get(eventName)!.add(local);

	(async () => {
		try {
			const entry = await getOrCreateEntry(channelName);
			if (!entry) return;

			entry.refCount += 1;
			// Reclaiming this connection — cancel any pending close.
			const pendingClose = closeTimers.get(channelName);
			if (pendingClose) { clearTimeout(pendingClose); closeTimers.delete(channelName); }
			const listener = (msg: any) => handler(msg?.data);
			// Ably v2 channel.subscribe returns a Promise. Swallow rejections
			// (e.g. channel suspended due to token failure) so they don't
			// surface as uncaught promise errors in the dev overlay.
			try {
				const ret = entry.channel.subscribe(eventName, listener) as any;
				if (ret && typeof ret.then === 'function') {
					(ret as Promise<unknown>).catch((err: any) => {
						if (__DEV__) console.warn(`[realtime] ${channelName}/${eventName} subscribe rejected`, err?.message ?? err);
					});
				}
			} catch (err: any) {
				if (__DEV__) console.warn(`[realtime] ${channelName}/${eventName} subscribe threw`, err?.message ?? err);
			}

			const doCleanup = () => {
				try { entry.channel.unsubscribe(eventName, listener); } catch { /* non-fatal */ }
				releaseEntry(channelName, entry);
			};

			if (isCancelled) {
				// Component already unmounted — clean up immediately
				doCleanup();
			} else {
				cleanupFn = doCleanup;
			}
		} catch {
			/* non-fatal — component will re-subscribe on next render if needed */
		}
	})();

	return () => {
		isCancelled = true;
		byEvent.get(eventName)?.delete(local);
		if (cleanupFn) {
			cleanupFn();
			cleanupFn = null;
		}
	};
}

/** Call on logout to close all pooled connections. */
export function disconnectRealtime(): void {
	for (const [, timer] of closeTimers) clearTimeout(timer);
	closeTimers.clear();
	for (const [, entry] of pool) {
		try { entry.client?.close?.(); } catch { /* non-fatal */ }
	}
	pool.clear();
	poolInit.clear();
	setRealtimeAuth(null, null);
}
