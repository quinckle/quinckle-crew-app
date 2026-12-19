/**
 * Print transport — native (Android / iOS) side.
 *
 * On phones the print path lives in services/printer.ts and is unchanged:
 * DantSu (react-native-thermal-printer) for Bluetooth/TCP, services/usbPrinter
 * for USB. This file only exists so printer.ts can import './printTransport'
 * on every platform; Metro resolves printTransport.web.ts for the desktop
 * (Electron) build, where the shell does the printing.
 *
 * Keeping the phone path in printer.ts (instead of moving it here, as the
 * September desktop branch did) means bringing the desktop shell in changes
 * nothing about how phones print.
 */
import type {
  BluetoothDevice, TransportCapabilities, TransportJob, UsbPrinterDevice,
} from './printTypes';

/** False on phones; printTransport.web.ts answers true inside the Electron shell. */
export function isDesktop(): boolean {
  return false;
}

export async function initTransport(): Promise<void> {}

export function capabilities(): TransportCapabilities {
  return { bluetooth: true, network: true, usb: true };
}

export function isUsbSupported(): boolean {
  return false;
}

export async function listUsbPrinters(): Promise<UsbPrinterDevice[]> {
  return [];
}

export async function probeNetwork(): Promise<boolean> {
  return false;
}

export async function scanBluetooth(): Promise<BluetoothDevice[]> {
  return [];
}

export async function sendToPrinter(_job: TransportJob): Promise<void> {
  throw new Error('PRINTER_TRANSPORT_DESKTOP_ONLY');
}
