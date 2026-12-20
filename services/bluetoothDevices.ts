/**
 * Makes sure Android's paired printers are loaded before a Bluetooth print.
 *
 * The native module prints only to printers in a list it keeps in memory, and
 * only asking for the paired devices fills that list. It starts empty each time
 * the app starts, so every print failed ("Bluetooth Device Not Found") until
 * someone scanned on the Printer screen. The same happened when a phone took
 * over a printer it had never scanned.
 *
 * Kept free of React Native imports so it can be tested with plain node.
 */

/** Shown to staff as they are, perhaps on another phone than the printer's. */
export const NOT_PAIRED = 'Printer not found. On the phone that runs it, turn on Bluetooth and pair the printer in Bluetooth settings.';
export const NOT_ALLOWED = 'Bluetooth is not allowed. On the phone that runs the printer, allow "Nearby devices" for Crew in app settings.';
export const NO_ANSWER = 'Bluetooth did not respond. On the phone that runs the printer, turn Bluetooth off and on, then try again.';

interface Deps {
  /** The phone's paired devices. Calling it is what fills the native list. */
  listPaired: () => Promise<{ macAddress?: string; address?: string }[]>;
  /** Whether Crew may use Bluetooth, asking the user if it can. */
  allowed: () => Promise<boolean>;
  timeoutMs?: number;
}

export function createBluetoothDevices({ listPaired, allowed, timeoutMs = 10_000 }: Deps) {
  const loaded = new Set<string>();
  let loading: Promise<void> | null = null;

  /** Remember what a scan returned: the native list now holds these. */
  const remember = (devices: { macAddress?: string; address?: string }[]) => {
    for (const d of devices) {
      const address = d.macAddress ?? d.address;
      if (address) loaded.add(address);
    }
  };

  const load = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      remember(await Promise.race([
        listPaired(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(NO_ANSWER)), timeoutMs); }),
      ]));
    } finally {
      clearTimeout(timer);
    }
  };

  /** Resolves once this printer can be printed to; otherwise throws the reason. */
  const ensure = async (address: string): Promise<void> => {
    // Without the permission the native call never answers, so check first.
    if (!(await allowed())) throw new Error(NOT_ALLOWED);
    if (loaded.has(address)) return;
    // Several tickets can arrive together; they share one lookup.
    loading ??= load().finally(() => { loading = null; });
    await loading;
    if (!loaded.has(address)) throw new Error(NOT_PAIRED);
  };

  return { ensure, remember };
}
