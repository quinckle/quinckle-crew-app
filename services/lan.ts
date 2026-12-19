/**
 * One request to a machine on the venue's Wi-Fi (the main station).
 *
 * Why not plain fetch: when the Wi-Fi has no internet, Android moves the whole
 * app onto mobile data, and a Wi-Fi address can't be reached from there. The
 * native module (modules/quinckle-lan) sends these requests over the Wi-Fi or
 * cable itself. Without it (an older app, iOS, the desktop) this is the normal
 * client, which works whenever the Wi-Fi is the phone's only connection.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';
import { httpFetch } from './httpClient';

type LanModule = {
  request(url: string, method: string, headers: Record<string, string>, body: string | null, timeoutMs: number): Promise<{ status: number; body: string }>;
};
const native = requireOptionalNativeModule<LanModule>('QuinckleLan');

const parse = (text: string) => { try { return JSON.parse(text); } catch { return null; } };

export async function lanFetch(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs: number },
): Promise<{ status: number; json: any }> {
  const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers ?? {}) };
  const method = opts.method ?? 'GET';
  if (native && !url.startsWith('http://127.0.0.1')) {
    const r = await native.request(url, method, headers, opts.body ?? null, opts.timeoutMs);
    return { status: r.status, json: parse(r.body) };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const ctrl = new AbortController();
  try {
    const res = await Promise.race([
      httpFetch(url, { method, headers, body: opts.body, signal: ctrl.signal }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { ctrl.abort(); reject(new Error('timeout')); }, opts.timeoutMs); }),
    ]);
    return { status: res.status, json: parse(await res.text()) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
