/**
 * Credentials on desktop / web (see secureKV.ts).
 *
 * localStorage for now, so a paired desktop station survives a restart. The
 * desktop shell's plan is to move this into Electron safeStorage (Windows
 * DPAPI / macOS Keychain) before the app ships to venues — DESKTOP_SHELL.md,
 * "What is left" #2.
 */
const store = (): Storage | null => {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
};

export async function getSecure(key: string): Promise<string | null> {
  return store()?.getItem(`qsec:${key}`) ?? null;
}
export async function setSecure(key: string, value: string): Promise<void> {
  store()?.setItem(`qsec:${key}`, value);
}
export async function deleteSecure(key: string): Promise<void> {
  store()?.removeItem(`qsec:${key}`);
}
