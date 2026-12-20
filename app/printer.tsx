/**
 * Printer Pairing Screen (KOT_PRINTER_PLAN.md Phase 6)
 *
 * Accessible from both staff and cook profile pages.
 * Handles: scan BT devices, pair, unpair, test print, status display.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  Pressable,
  TextInput,
  Platform,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { QuinckleColors, Radius, Spacing, Typography } from '../constants/Colors';
import { PressScale } from '../components/ui/PressScale';
import { BottomSheet } from '../components/ui/BottomSheet';
import { ThemedDialog } from '../components/ui/themed-dialog';
import { WidthPickerSheet } from '../components/ui/WidthPickerSheet';
import { RolePickerSheet } from '../components/ui/RolePickerSheet';
import { NamePrinterSheet } from '../components/ui/NamePrinterSheet';
import { PrinterActionsSheet } from '../components/ui/PrinterActionsSheet';
import { PrinterResultSheet, type PrinterResult } from '../components/ui/PrinterResultSheet';
import {
  scan,
  unpair,
  printTest,
  ensureBluetoothPrinter,
  getStatus,
  getConfig,
  isUpiQrEnabled,
  setUpiQrEnabled,
  isBillLogoEnabled,
  setBillLogoEnabled,
  isUsbSupported,
  listUsbPrinters,
  type BluetoothDevice,
  type PrinterStatus,
  type UsbPrinterDevice,
} from '../services/printer';
import {
  printerApi, printersApi,
  type RegisteredPrinter, type PrinterRole, type PrinterInputBody,
} from '../services/api';
import { refreshLocalPrinters } from '../services/printSink';
import { invalidateInvoicePrinters } from '../services/billPrint';
import { getPrintDeviceId } from '../services/printDevice';
import { useAuth } from '../context/AuthContext';

/** Suffix shown after the paper width on the status card. Bluetooth is the
 *  historical default and stays unlabelled. */
/** The reason lives in the error's `code`; its text is only a fallback. */
function hasCode(err: any, code: string): boolean {
  return [err?.code, err?.message].some((v) => typeof v === 'string' && v.includes(code));
}

/**
 * The hardware's own name, numbered if another printer already has it. Five of
 * the venues' printers report exactly "BlueTooth Printer"; a second one added
 * with "Keep this name" would otherwise be refused as a duplicate.
 */
function uniqueName(base: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!used.has(base.trim().toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** Short form for the printer rows. */
const ROW_ROLE: Record<string, string> = { KOT: 'Tickets', BILL: 'Bills', BOTH: 'Tickets + bills' };

/** MOCKUP-TEMP: which layout option to show while we compare. */
const LAYOUT: 'A' | 'B' = 'B';

const ROLE_LABEL: Record<string, string> = {
  KOT: 'Kitchen tickets',
  BILL: 'Bills',
  BOTH: 'Kitchen tickets + bills',
};

const TRANSPORT_LABEL: Record<string, string> = {
  network: ' · Network',
  usb: ' · USB',
};

/** What the result sheet says a printer will now do. */
const ROLE_RESULT: Record<string, { added: string; removed: string }> = {
  KOT: { added: 'New kitchen tickets will print here.', removed: 'Kitchen tickets will stop printing on it.' },
  BILL: { added: 'Bills will print here.', removed: 'Bills will stop printing on it.' },
  BOTH: { added: 'Kitchen tickets and bills will print here.', removed: 'Kitchen tickets and bills will stop printing on it.' },
};

export default function PrinterScreen() {
  const insets = useSafeAreaInsets();
  const { staffInfo, device } = useAuth();
  // A Kitchen tablet has no staff member: the server knows it as device:<id>.
  const myId = staffInfo?.id ?? (device ? `device:${device.id}` : undefined);

  const [localStatus, setLocalStatus] = useState<PrinterStatus>(getStatus());
  const [config, setConfig] = useState(getConfig());
  const [serverStatus, setServerStatus] = useState<{
    printerName: string | null;
    paired: boolean;
    pairedByName: string | null;
    pairedById: string | null;
    kitchenMode: string;
    kotAutoPrint?: boolean;
  } | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [devices, setDevices] = useState<BluetoothDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<BluetoothDevice | null>(null);
  const [isPairing, setIsPairing] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isUnpairing, setIsUnpairing] = useState(false);
  const [showScanView, setShowScanView] = useState(false);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);
  const [upiQr, setUpiQr] = useState(isUpiQrEnabled());
  const [billLogo, setBillLogo] = useState(isBillLogoEnabled());

  // Network (LAN/WiFi) printer entry
  const [showNetworkForm, setShowNetworkForm] = useState(false);
  const [networkIp, setNetworkIp] = useState('');
  const [networkPort, setNetworkPort] = useState('9100');

  // USB (OTG) printers. `usbAvailable` is false on builds without the native
  // patch — devices on an older APK still receive this JS over OTA, so the
  // whole USB section must stay hidden there rather than crash on print.
  const usbAvailable = isUsbSupported();
  const [usbDevices, setUsbDevices] = useState<UsbPrinterDevice[]>([]);
  const [isUsbScanning, setIsUsbScanning] = useState(false);
  const [selectedUsb, setSelectedUsb] = useState<UsbPrinterDevice | null>(null);

  const handleUpiQrToggle = useCallback((next: boolean) => {
    setUpiQr(next);
    Haptics.selectionAsync();
    void setUpiQrEnabled(next);
  }, []);

  const handleBillLogoToggle = useCallback((next: boolean) => {
    setBillLogo(next);
    Haptics.selectionAsync();
    void setBillLogoEnabled(next);
  }, []);

  const [dialog, setDialog] = useState<{
    visible: boolean; title: string; message: string;
    actions: { label: string; variant?: 'default' | 'danger' | 'primary'; onPress: () => void }[];
  }>({ visible: false, title: '', message: '', actions: [] });

  // ── Load server status on mount ────────────────────────────────────────────

  const loadServerStatus = useCallback(async () => {
    try {
      const res = await printerApi.getStatus();
      setServerStatus(res.data);
    } catch { /* non-fatal */ }
  }, []);

  useEffect(() => {
    loadServerStatus();
    setLocalStatus(getStatus());
    setConfig(getConfig());
  }, [loadServerStatus]);

  // ── Toast helper ───────────────────────────────────────────────────────────

  function showToast(message: string, ok: boolean) {
    setToast({ message, ok });
    // A failure says what to do about it, so it stays up long enough to read.
    setTimeout(() => setToast(null), ok ? 3000 : 6000);
  }

  // ── Scan ───────────────────────────────────────────────────────────────────

  async function handleScan() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsScanning(true);
    setDevices([]);
    setShowScanView(true);
    // USB enumeration is instant and permission-free, so fold it into the same
    // gesture — the crew opens one screen and sees every reachable printer.
    void refreshUsbDevices();
    try {
      const found = await scan();
      setDevices(found);
      if (found.length === 0) showToast('No Bluetooth devices found. Make sure the printer is on and paired in Android Settings.', false);
    } catch (err: any) {
      if (err?.message === 'BLUETOOTH_PERMISSION_DENIED') {
        showToast('Bluetooth permission denied. Go to Settings → App Permissions and allow Nearby Devices.', false);
      } else {
        showToast('Bluetooth scan failed. Make sure Bluetooth is on and try again.', false);
      }
    } finally {
      setIsScanning(false);
    }
  }

  // ── Paper width picker ───────────────────────────────────────────────────────
  // Opens a bottom sheet with the standard roll widths; invokes `onPick` with
  // the chosen width in mm. Used by both the Bluetooth and network pairing flows.

  const [widthPickerVisible, setWidthPickerVisible] = useState(false);
  const widthPickerCallback = useRef<((widthMM: number) => void) | null>(null);

  function chooseWidth(onPick: (widthMM: number) => void) {
    widthPickerCallback.current = onPick;
    setWidthPickerVisible(true);
  }

  function handleWidthPick(widthMM: number) {
    setWidthPickerVisible(false);
    const cb = widthPickerCallback.current;
    widthPickerCallback.current = null;
    cb?.(widthMM);
  }

  // ── The venue's printer registry ────────────────────────────────────────────

  const [registered, setRegistered] = useState<RegisteredPrinter[]>([]);
  const [myDeviceId, setMyDeviceId] = useState<string>('');
  const [busyPrinterId, setBusyPrinterId] = useState<string | null>(null);

  const [rolePickerVisible, setRolePickerVisible] = useState(false);
  const [rolePickerCurrent, setRolePickerCurrent] = useState<PrinterRole | undefined>();
  const rolePickerCallback = useRef<((role: PrinterRole) => void) | null>(null);

  function chooseRole(onPick: (role: PrinterRole) => void, current?: PrinterRole) {
    rolePickerCallback.current = onPick;
    setRolePickerCurrent(current);
    setRolePickerVisible(true);
  }

  function handleRolePick(role: PrinterRole) {
    setRolePickerVisible(false);
    const cb = rolePickerCallback.current;
    rolePickerCallback.current = null;
    cb?.(role);
  }

  // Name sheet. `nameOpen` is separate from its content so the text doesn't
  // blank out while the sheet slides away.
  const [nameOpen, setNameOpen] = useState(false);
  const [nameSheet, setNameSheet] = useState<{
    title: string;
    initialName: string;
    systemName?: string | null;
    takenNames: string[];
    skipLabel?: string;
  }>({ title: '', initialName: '', takenNames: [] });
  const nameCallback = useRef<((name: string | null) => void) | null>(null);

  function chooseName(opts: typeof nameSheet, onDone: (name: string | null) => void) {
    nameCallback.current = onDone;
    setNameSheet(opts);
    setNameOpen(true);
  }

  function finishName(name: string | null) {
    setNameOpen(false);
    const cb = nameCallback.current;
    nameCallback.current = null;
    cb?.(name);
  }

  /**
   * Last step of adding a printer: what staff will call it. Skipping keeps the
   * hardware's own name — numbered if another printer already has it.
   */
  function askNameThen(systemName: string, go: (name: string) => void) {
    const taken = registered.map((p) => p.name);
    const fallback = uniqueName(systemName, taken);
    chooseName(
      {
        title: 'Name this printer',
        initialName: fallback,
        systemName,
        takenNames: taken,
        skipLabel: `Keep “${fallback}”`,
      },
      (name) => go(name ?? fallback),
    );
  }

  const loadPrinters = useCallback(async () => {
    try {
      const [res, deviceId] = await Promise.all([printersApi.list(), getPrintDeviceId()]);
      setRegistered(res?.data ?? []);
      setMyDeviceId(deviceId);
      // Keep what this device actually drives in step with what the server says.
      await refreshLocalPrinters();
      // The Print Invoice picker caches this list — a change made here must
      // show up on the very next bill, not five minutes later.
      invalidateInvoicePrinters();
      setLocalStatus(getStatus());
      setConfig(getConfig());
    } catch {
      /* offline — the cached local list still prints */
    }
  }, []);

  useEffect(() => { void loadPrinters(); }, [loadPrinters]);

  // Green / red sheet after a printer is added or removed. `resultOpen` is
  // separate from its content so the text doesn't blank out mid-slide.
  const [resultOpen, setResultOpen] = useState(false);
  const [result, setResult] = useState<PrinterResult | null>(null);
  const [resultPrinter, setResultPrinter] = useState<RegisteredPrinter | null>(null);

  function showResult(next: PrinterResult, printer: RegisteredPrinter | null = null) {
    setResult(next);
    setResultPrinter(printer);
    setResultOpen(true);
  }

  // The ⋯ menu on a printer's row.
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPrinter, setMenuPrinter] = useState<RegisteredPrinter | null>(null);

  /** Close the ⋯ menu, then run the action once it has slid away. */
  function fromMenu(action: (printer: RegisteredPrinter) => void) {
    const printer = menuPrinter;
    setMenuOpen(false);
    if (printer) setTimeout(() => action(printer), 280);
  }

  /** Register a printer this device can physically reach, and take its host slot. */
  const registerPrinter = useCallback(async (body: PrinterInputBody) => {
    const deviceId = await getPrintDeviceId();
    const res = await printersApi.create({ ...body, hostDeviceId: deviceId });
    await loadPrinters();
    const transport = TRANSPORT_LABEL[String(body.transport).toLowerCase()] ?? ' · Bluetooth';
    showResult({
      kind: 'connected',
      title: 'Printer connected',
      detail: `${body.name} · ${body.paperWidth}mm${transport}`,
      message: ROLE_RESULT[body.role]?.added ?? ROLE_RESULT.KOT.added,
    }, res?.data ?? null);
  }, [loadPrinters]);

  const handleRename = useCallback((printer: RegisteredPrinter) => {
    const others = registered.filter((p) => p.id !== printer.id).map((p) => p.name);
    chooseName(
      {
        title: 'Rename printer',
        initialName: printer.name,
        systemName: printer.systemName ?? null,
        takenNames: others,
      },
      (name) => {
        if (!name || name === printer.name) return;
        void (async () => {
          setBusyPrinterId(printer.id);
          try {
            await printersApi.update(printer.id, { name });
            await loadPrinters();
            showToast(`Renamed to ${name}`, true);
          } catch (err: any) {
            showToast(
              hasCode(err, 'PRINTER_NAME_TAKEN')
                ? `Another printer is already called “${name}”.`
                : 'Could not rename this printer',
              false,
            );
          } finally {
            setBusyPrinterId(null);
          }
        })();
      },
    );
  // chooseName only touches setters and a ref, so it is stable in practice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registered, loadPrinters]);

  const handleChangeRole = useCallback((printer: RegisteredPrinter) => {
    chooseRole((role) => {
      void (async () => {
        setBusyPrinterId(printer.id);
        try {
          await printersApi.update(printer.id, { role });
          await loadPrinters();
        } catch {
          showToast('Could not change what this printer prints', false);
        } finally {
          setBusyPrinterId(null);
        }
      })();
    }, printer.role);
  }, [loadPrinters]);

  /**
   * Where a bill goes when nobody picks: the live app's Print Invoice, and any
   * phone at a venue with only one invoice printer. The server keeps exactly one
   * default per venue, so setting it here clears the old one.
   */
  const handleMakeDefault = useCallback(async (printer: RegisteredPrinter) => {
    setBusyPrinterId(printer.id);
    try {
      await printersApi.update(printer.id, { isDefaultBill: true });
      await loadPrinters();
      showToast(`Bills print on ${printer.name} unless someone picks another`, true);
    } catch {
      showToast(`Could not make ${printer.name} the default`, false);
    } finally {
      setBusyPrinterId(null);
    }
  }, [loadPrinters]);

  const handleTakeOverHost = useCallback(async (printer: RegisteredPrinter) => {
    setBusyPrinterId(printer.id);
    try {
      await printersApi.claimHost(printer.id, await getPrintDeviceId());
      await loadPrinters();
      // Taking over does not pair this phone with the printer. Say so now, not
      // when the first bill fails.
      if (printer.transport === 'BLUETOOTH' && printer.address) {
        try {
          await ensureBluetoothPrinter(printer.address);
        } catch (err: any) {
          showToast(err.message, false);
          return;
        }
      }
      showToast(`This device now drives ${printer.name}`, true);
    } catch (err: any) {
      showToast(
        hasCode(err, 'PRINTER_BLUETOOTH_HOST_TAKEN')
          ? 'This device already has a Bluetooth printer. A phone can only drive one.'
          : `Could not take over ${printer.name}`,
        false,
      );
    } finally {
      setBusyPrinterId(null);
    }
  }, [loadPrinters]);

  const handleTestPrinter = useCallback(async (printer: RegisteredPrinter) => {
    setBusyPrinterId(printer.id);
    try {
      const result = await printTest({ printerId: printer.id });
      showToast(result.status === 'printed' ? `Test sent to ${printer.name}` : `${printer.name}: ${result.error}`, result.status === 'printed');
    } finally {
      setBusyPrinterId(null);
    }
  }, []);

  const handleRemovePrinter = useCallback((printer: RegisteredPrinter) => {
    setDialog({
      visible: true,
      title: `Remove ${printer.name}?`,
      message: printer.role === 'BILL'
        ? 'Bills will stop printing here.'
        : 'Kitchen tickets will stop printing here.',
      actions: [
        // ThemedDialog never closes itself — each button must, or its overlay
        // stays up and swallows every tap until the back button.
        { label: 'Cancel', onPress: () => setDialog((d) => ({ ...d, visible: false })) },
        {
          label: 'Remove',
          variant: 'danger' as const,
          onPress: () => {
            setDialog((d) => ({ ...d, visible: false }));
            void (async () => {
              setBusyPrinterId(printer.id);
              try {
                await printersApi.remove(printer.id);
                await loadPrinters();
                showResult({
                  kind: 'removed',
                  title: 'Printer removed',
                  detail: printer.name,
                  message: ROLE_RESULT[printer.role]?.removed ?? ROLE_RESULT.KOT.removed,
                });
              } catch {
                showToast(`Could not remove ${printer.name}`, false);
              } finally {
                setBusyPrinterId(null);
              }
            })();
          },
        },
      ],
    });
  }, [loadPrinters]);

  // A default only means something once there's a choice to make.
  const invoicePrinterCount = registered.filter(
    (p) => p.enabled && (p.role === 'BILL' || p.role === 'BOTH'),
  ).length;

  // ── Pair (Bluetooth) ─────────────────────────────────────────────────────────

  function handlePair(device: BluetoothDevice) {
    // Width first (fixes the old always-58mm bug), then what it prints.
    chooseWidth((width) => chooseRole((role) =>
      askNameThen(device.name || 'Bluetooth printer', (name) => void doPairBluetooth(device, width, role, name))));
  }

  // Registered on the SERVER first, then mirrored locally by loadPrinters. The
  // registry is the source of truth now, so a local-only pairing would just be
  // wiped by the next sync — and a venue with two printers needs both devices
  // to agree on which one drives what.
  async function doPairBluetooth(device: BluetoothDevice, width: number, role: PrinterRole, name: string) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSelectedDevice(device);
    setIsPairing(true);
    try {
      await registerPrinter({
        name,
        systemName: device.name || 'Bluetooth printer',
        role,
        transport: 'BLUETOOTH',
        address: device.address,
        paperWidth: width,
      });
      setShowScanView(false);
    } catch (err: any) {
      showToast(
        hasCode(err, 'PRINTER_BLUETOOTH_HOST_TAKEN')
          ? 'This device already drives a Bluetooth printer. Bluetooth printers pair one-to-one — use a second device, or a network/USB printer.'
          : hasCode(err, 'PRINTER_NAME_TAKEN')
            ? `Another printer is already called “${name}”.`
            : `Failed to pair with ${device.name}`,
        false,
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setIsPairing(false);
      setSelectedDevice(null);
    }
  }

  // ── Pair (Network / LAN) ──────────────────────────────────────────────────────

  function handlePairNetwork() {
    const ip = networkIp.trim();
    if (!ip) {
      showToast('Enter the printer IP address', false);
      return;
    }
    chooseWidth((width) => chooseRole((role) =>
      askNameThen(`Network printer (${ip})`, (name) => void doPairNetwork(ip, width, role, name))));
  }

  async function doPairNetwork(ip: string, width: number, role: PrinterRole, name: string) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const port = parseInt(networkPort, 10) || 9100;
    setIsPairing(true);
    try {
      await registerPrinter({
        name,
        systemName: `Network printer (${ip})`,
        role, transport: 'NETWORK', ip, port, paperWidth: width,
      });
      setShowScanView(false);
      setShowNetworkForm(false);
    } catch (err: any) {
      showToast(
        hasCode(err, 'PRINTER_DUPLICATE')
          ? 'That printer is already in the list.'
          : hasCode(err, 'PRINTER_NAME_TAKEN')
            ? `Another printer is already called “${name}”.`
            : 'Failed to reach the network printer. Check the IP and that it is on the same WiFi.',
        false,
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setIsPairing(false);
    }
  }

  // ── Pair (USB / OTG) ─────────────────────────────────────────────────────────

  const refreshUsbDevices = useCallback(async () => {
    if (!usbAvailable) return;
    setIsUsbScanning(true);
    try {
      setUsbDevices(await listUsbPrinters());
    } finally {
      setIsUsbScanning(false);
    }
  }, [usbAvailable]);

  function handlePairUsb(device: UsbPrinterDevice) {
    chooseWidth((width) => chooseRole((role) =>
      askNameThen(device.deviceName || 'USB printer', (name) => void doPairUsb(device, width, role, name))));
  }

  async function doPairUsb(device: UsbPrinterDevice, width: number, role: PrinterRole, name: string) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSelectedUsb(device);
    setIsPairing(true);
    try {
      await registerPrinter({
        name,
        systemName: device.deviceName || 'USB printer',
        role,
        transport: 'USB',
        usbVendorId: device.vendorId,
        usbProductId: device.productId,
        paperWidth: width,
      });
      setShowScanView(false);
    } catch (err: any) {
      showToast(
        hasCode(err, 'PRINTER_DUPLICATE')
          // Two printers of the SAME MODEL report identical vendor/product ids,
          // and neither platform can currently tell them apart. Say so rather
          // than adding a second row that silently drives the first printer.
          ? 'A printer with these USB ids is already in the list. Two identical USB printers cannot be told apart yet — use different models, or connect one over the network.'
          : hasCode(err, 'PRINTER_NAME_TAKEN')
            ? `Another printer is already called “${name}”.`
            : `Failed to pair with ${device.deviceName}`,
        false,
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setIsPairing(false);
      setSelectedUsb(null);
    }
  }

  // ── Unpair ─────────────────────────────────────────────────────────────────

  function confirmUnpair() {
    setDialog({
      visible: true,
      title: 'Unpair Printer',
      message: 'This will disconnect the printer from your phone. You can re-pair at any time.',
      actions: [
        { label: 'Cancel', onPress: () => setDialog((d) => ({ ...d, visible: false })) },
        {
          label: 'Unpair', variant: 'danger', onPress: async () => {
            setDialog((d) => ({ ...d, visible: false }));
            setIsUnpairing(true);
            const name = config?.name ?? 'Printer';
            try {
              await unpair();
              await printerApi.setPairing({ pairedTo: null });
              setLocalStatus('unpaired');
              setConfig(null);
              await loadServerStatus();
              showResult({
                kind: 'removed',
                title: 'Printer unpaired',
                detail: name,
                message: 'This phone no longer prints. You can pair again any time.',
              });
            } catch {
              showToast('Failed to unpair', false);
            } finally {
              setIsUnpairing(false);
            }
          }
        },
      ],
    });
  }

  // ── Test print ─────────────────────────────────────────────────────────────

  async function handleTestPrint() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsTesting(true);
    try {
      const result = await printTest();
      if (result.status === 'printed') {
        showToast('Test page printed!', true);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } else {
        showToast(result.error ?? 'Print failed — check printer connection', false);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
    } finally {
      setIsTesting(false);
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const isPairedLocally = localStatus === 'connected' || localStatus === 'disconnected';
  const serverPairedBySomeoneElse = serverStatus?.paired && serverStatus?.pairedById !== myId;

  const transportName = (t?: string | null) => {
    const k = String(t ?? '').toLowerCase();
    return k === 'usb' ? 'USB' : k === 'network' ? 'Wi-Fi' : 'Bluetooth';
  };
  const myPrinter = registered.find((p) => p.hostDeviceId === myDeviceId) ?? null;
  const connectedHere = localStatus === 'connected';

  /** One venue printer: icon with a status dot, name, what it prints, where it
   *  is connected; one small action on the right. Tapping the row opens its
   *  actions (rename, what it prints, remove). */
  const printerRow = (printer: RegisteredPrinter, i: number, compact: boolean) => {
    const mine = printer.hostDeviceId === myDeviceId;
    const busy = busyPrinterId === printer.id;
    const failed = !!printer.lastError;
    const where = failed ? 'Last print failed'
      : mine ? 'This phone' : printer.hostDeviceId ? 'Another phone' : 'Not connected';
    return (
      <View key={printer.id}>
        {i > 0 && <View style={styles.dividerWide} />}
        <Pressable
          style={({ pressed }) => [styles.printerRow, pressed && styles.rowPressed]}
          onPress={() => { setMenuPrinter(printer); setMenuOpen(true); }}
          accessibilityRole="button"
          accessibilityLabel={`${printer.name}, ${ROLE_LABEL[printer.role]}, ${where}`}
        >
          <View style={styles.printerIcon}>
            <Ionicons name="print-outline" size={20} color={QuinckleColors.textPrimary} />
            {(mine || failed) && (
              <View style={[styles.printerDot, { backgroundColor: failed ? QuinckleColors.warning : QuinckleColors.success }]} />
            )}
          </View>
          <View style={styles.rowText}>
            <Text style={styles.printerName} numberOfLines={1}>{printer.name}</Text>
            <Text style={styles.rowSub} numberOfLines={2}>
              {ROW_ROLE[printer.role] ?? ROLE_LABEL[printer.role]}
              <Text style={failed ? styles.subWarn : mine ? styles.subOk : undefined}>{` · ${where}`}</Text>
            </Text>
          </View>
          {busy ? (
            <Spinner size="small" color={QuinckleColors.textSecondary} />
          ) : compact ? (
            <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textMuted} />
          ) : (
            <PressScale
              scaleTo={0.95}
              style={styles.smallBtn}
              onPress={() => void (mine ? handleTestPrinter(printer) : handleTakeOverHost(printer))}
              accessibilityRole="button"
              accessibilityLabel={mine ? `Test ${printer.name}` : `Use ${printer.name} on this phone`}
            >
              <Text style={styles.smallBtnText}>{mine ? 'Test' : 'Use here'}</Text>
            </PressScale>
          )}
        </Pressable>
      </View>
    );
  };

  /** Bill options for prints from this phone. */
  const billOptions = (
    <View style={styles.card}>
      <Pressable style={styles.row} onPress={() => handleUpiQrToggle(!upiQr)} accessibilityRole="switch" accessibilityState={{ checked: upiQr }} accessibilityLabel="UPI QR on bills">
        <Ionicons name="qr-code-outline" size={21} color={QuinckleColors.textPrimary} />
        <Text style={[styles.rowLabel, styles.rowText]}>UPI QR on bills</Text>
        <Toggle on={upiQr} />
      </Pressable>
      {/* Venue logo at the top of bills — Android only, the iOS printer
          bridge can't print images. */}
      {Platform.OS === 'android' && (
        <>
          <View style={styles.dividerIcon} />
          <Pressable style={styles.row} onPress={() => handleBillLogoToggle(!billLogo)} accessibilityRole="switch" accessibilityState={{ checked: billLogo }} accessibilityLabel="Logo on bills">
            <Ionicons name="image-outline" size={21} color={QuinckleColors.textPrimary} />
            <Text style={[styles.rowLabel, styles.rowText]}>Logo on bills</Text>
            <Toggle on={billLogo} />
          </Pressable>
        </>
      )}
      {isPairedLocally && (
        <>
          <View style={styles.dividerIcon} />
          <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={confirmUnpair} disabled={isUnpairing} accessibilityRole="button">
            {isUnpairing ? <Spinner size="small" color={DANGER} /> : <Ionicons name="close-circle-outline" size={21} color={DANGER} />}
            <Text style={[styles.rowLabel, styles.rowText, { color: DANGER }]}>Stop printing from this phone</Text>
          </Pressable>
        </>
      )}
    </View>
  );

  // Venue-wide print settings (auto-print, bill QR, logo position) are edited
  // in the partner app and dashboard; crew devices only follow them.
  const partnerNote = <Text style={styles.note}>Auto-print is set in the Partner app.</Text>;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Header (Partner §4.6): round back, title; option A adds "+" */}
      <View style={styles.header}>
        <PressScale scaleTo={0.92} onPress={() => router.back()} style={styles.roundBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={22} color={QuinckleColors.textPrimary} />
        </PressScale>
        <Text style={styles.headerTitle}>Printers</Text>
        {LAYOUT === 'A' && (
          <PressScale scaleTo={0.92} onPress={handleScan} style={styles.roundBtn} accessibilityRole="button" accessibilityLabel="Add a printer">
            <Ionicons name="add" size={24} color={QuinckleColors.textPrimary} />
          </PressScale>
        )}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollBody, { paddingBottom: insets.bottom + Spacing.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        {LAYOUT === 'A' ? (
          <>
            {/* A · Just the list: every printer, one action each; bill options under it */}
            <View style={styles.card}>
              {registered.length === 0 ? (
                <View style={styles.empty}>
                  <Text style={styles.emptyTitle}>No printers yet</Text>
                  <Text style={styles.emptyText}>Add one and choose what it prints.</Text>
                  <PressScale scaleTo={0.97} style={[styles.mainBtn, styles.emptyBtn]} onPress={handleScan} accessibilityRole="button">
                    <Text style={styles.mainBtnText}>Add a printer</Text>
                  </PressScale>
                </View>
              ) : registered.map((p, i) => printerRow(p, i, false))}
            </View>
            {partnerNote}
            <Text style={styles.sectionLabel}>Bills from this phone</Text>
            {billOptions}
          </>
        ) : (
          <>
            {/* B · This phone first: what this phone prints to, then the rest */}
            <View style={styles.hero}>
              <Text style={styles.heroLabel}>This phone prints to</Text>
              {isPairedLocally && config ? (
                <>
                  <Text style={styles.heroName} numberOfLines={1}>{config.name}</Text>
                  <View style={styles.heroStatus}>
                    <View style={[styles.heroDot, { backgroundColor: connectedHere ? QuinckleColors.success : QuinckleColors.warning }]} />
                    <Text style={styles.heroStatusText}>
                      {connectedHere ? `Connected · ${transportName(config.transport)}` : 'Not reachable · check the printer'}
                    </Text>
                  </View>
                  <View style={styles.heroBtns}>
                    <PressScale scaleTo={0.97} style={[styles.mainBtn, styles.heroBtnFlex, isTesting && styles.busy]} onPress={handleTestPrint} disabled={isTesting} accessibilityRole="button">
                      {isTesting ? <Spinner size="small" color="#fff" /> : <Ionicons name="print-outline" size={18} color="#fff" />}
                      <Text style={styles.mainBtnText}>Print a test</Text>
                    </PressScale>
                    <PressScale scaleTo={0.97} style={styles.ghostBtn} onPress={handleScan} accessibilityRole="button">
                      <Text style={styles.ghostBtnText}>Change</Text>
                    </PressScale>
                  </View>
                </>
              ) : (
                <>
                  <Text style={[styles.heroName, styles.heroNameOff]}>No printer yet</Text>
                  <Text style={styles.heroStatusText}>
                    {myPrinter ? `${myPrinter.name} is set up but not reachable` : serverPairedBySomeoneElse
                      ? `${serverStatus?.pairedByName ?? 'Another phone'} prints right now`
                      : 'Kitchen tickets and bills won’t print from here'}
                  </Text>
                  <PressScale scaleTo={0.97} style={[styles.mainBtn, styles.heroSingle]} onPress={handleScan} accessibilityRole="button">
                    <Ionicons name="add" size={20} color="#fff" />
                    <Text style={styles.mainBtnText}>Pair a printer</Text>
                  </PressScale>
                </>
              )}
            </View>

            {registered.length > 0 && (
              <>
                <Text style={styles.sectionLabel}>All printers</Text>
                <View style={styles.card}>{registered.map((p, i) => printerRow(p, i, true))}</View>
              </>
            )}
            <Text style={styles.sectionLabel}>Bills from this phone</Text>
            {billOptions}
            {partnerNote}
          </>
        )}
      </ScrollView>

      {/* Add a printer: Bluetooth, USB, network — in a sheet, not on the page */}
      <BottomSheet visible={showScanView} onClose={() => { setShowScanView(false); setShowNetworkForm(false); }} title="Add a printer" maxHeightRatio={0.85}>
        <View style={styles.sheetBody}>
          <View style={styles.scanHead}>
            <Text style={[styles.sectionLabel, styles.scanLabel]}>Bluetooth</Text>
            {isScanning ? <Spinner size="small" color={QuinckleColors.textSecondary} /> : (
              <Pressable onPress={handleScan} hitSlop={8} accessibilityRole="button" accessibilityLabel="Scan again">
                <Text style={styles.linkText}>Scan again</Text>
              </Pressable>
            )}
          </View>
          <View style={styles.sheetCard}>
            {devices.length === 0 && (
              <Text style={styles.emptyText}>{isScanning ? 'Looking for printers nearby…' : 'None found. Switch the printer on and scan again.'}</Text>
            )}
            {devices.map((device, i) => {
              const pairing = isPairing && selectedDevice?.address === device.address;
              return (
                <View key={device.address}>
                  {i > 0 && <View style={styles.dividerIcon} />}
                  <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed, pairing && styles.busy]} onPress={() => handlePair(device)} disabled={isPairing} accessibilityRole="button">
                    <Ionicons name="bluetooth" size={20} color={QuinckleColors.textPrimary} />
                    <View style={styles.rowText}>
                      <Text style={styles.rowLabel} numberOfLines={1}>{device.name}</Text>
                      <Text style={styles.rowSub} numberOfLines={1}>{device.address}</Text>
                    </View>
                    {pairing ? <Spinner size="small" color={QuinckleColors.primary} /> : <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textMuted} />}
                  </Pressable>
                </View>
              );
            })}
          </View>

          {/* USB / OTG printers — hidden on builds without the native USB bridge. */}
          {usbAvailable && (
            <>
              <View style={styles.scanHead}>
                <Text style={[styles.sectionLabel, styles.scanLabel]}>USB cable</Text>
                {isUsbScanning ? <Spinner size="small" color={QuinckleColors.textSecondary} /> : (
                  <Pressable onPress={() => void refreshUsbDevices()} hitSlop={8} accessibilityRole="button" accessibilityLabel="Check USB again">
                    <Text style={styles.linkText}>Check again</Text>
                  </Pressable>
                )}
              </View>
              <View style={styles.sheetCard}>
                {usbDevices.length === 0 && !isUsbScanning && (
                  <Text style={styles.emptyText}>None found. Connect it with an OTG cable.</Text>
                )}
                {usbDevices.map((device, i) => {
                  const pairing = isPairing && selectedUsb?.vendorId === device.vendorId && selectedUsb?.productId === device.productId;
                  return (
                    <View key={`${device.vendorId}:${device.productId}`}>
                      {i > 0 && <View style={styles.dividerIcon} />}
                      <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed, pairing && styles.busy]} onPress={() => handlePairUsb(device)} disabled={isPairing} accessibilityRole="button">
                        <Ionicons name="hardware-chip-outline" size={20} color={QuinckleColors.textPrimary} />
                        <View style={styles.rowText}>
                          <Text style={styles.rowLabel} numberOfLines={1}>{device.deviceName}</Text>
                          <Text style={styles.rowSub} numberOfLines={1}>{device.vendorId}:{device.productId}</Text>
                        </View>
                        {pairing ? <Spinner size="small" color={QuinckleColors.primary} /> : <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textMuted} />}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </>
          )}

          <Text style={styles.sectionLabel}>Wi-Fi or network</Text>
          <View style={styles.sheetCard}>
            {!showNetworkForm ? (
              <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={() => setShowNetworkForm(true)} accessibilityRole="button">
                <Ionicons name="wifi-outline" size={20} color={QuinckleColors.textPrimary} />
                <Text style={[styles.rowLabel, styles.rowText]}>Enter its IP address</Text>
                <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textMuted} />
              </Pressable>
            ) : (
              <View style={styles.netForm}>
                <View style={styles.netFields}>
                  <TextInput
                    style={[styles.input, styles.inputIp]}
                    placeholder="192.168.1.50"
                    placeholderTextColor={QuinckleColors.textMuted}
                    value={networkIp}
                    onChangeText={setNetworkIp}
                    keyboardType="numbers-and-punctuation"
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel="Printer IP address"
                  />
                  <TextInput
                    style={[styles.input, styles.inputPort]}
                    placeholder="9100"
                    placeholderTextColor={QuinckleColors.textMuted}
                    value={networkPort}
                    onChangeText={setNetworkPort}
                    keyboardType="number-pad"
                    accessibilityLabel="Port"
                  />
                </View>
                <PressScale scaleTo={0.98} style={[styles.mainBtn, isPairing && styles.busy]} onPress={handlePairNetwork} disabled={isPairing} accessibilityRole="button">
                  {isPairing ? <Spinner size="small" color="#fff" /> : null}
                  <Text style={styles.mainBtnText}>Connect</Text>
                </PressScale>
              </View>
            )}
          </View>
        </View>
      </BottomSheet>

      {/* Toast */}
      {toast && (
        <View style={[styles.toast, { bottom: insets.bottom + Spacing.xl }]}>
          <Ionicons name={toast.ok ? 'checkmark-circle' : 'alert-circle'} size={18} color={toast.ok ? QuinckleColors.success : DANGER} />
          <Text style={styles.toastText}>{toast.message}</Text>
        </View>
      )}

      <PrinterActionsSheet
        visible={menuOpen}
        printerName={menuPrinter?.name ?? 'Printer'}
        canMakeDefault={
          !!menuPrinter
          && invoicePrinterCount >= 2
          && (menuPrinter.role === 'BILL' || menuPrinter.role === 'BOTH')
          && !menuPrinter.isDefaultBill
        }
        onRename={() => fromMenu(handleRename)}
        onChangeRole={() => fromMenu(handleChangeRole)}
        onMakeDefault={() => fromMenu((p) => void handleMakeDefault(p))}
        onRemove={() => fromMenu(handleRemovePrinter)}
        onClose={() => setMenuOpen(false)}
      />

      <PrinterResultSheet
        visible={resultOpen}
        result={result}
        onClose={() => setResultOpen(false)}
        onTestPrint={resultPrinter ? () => {
          const printer = resultPrinter;
          setResultOpen(false);
          void handleTestPrinter(printer);
        } : undefined}
      />

      <ThemedDialog
        visible={dialog.visible}
        title={dialog.title}
        message={dialog.message}
        actions={dialog.actions}
        onClose={() => setDialog((d) => ({ ...d, visible: false }))}
      />

      <WidthPickerSheet
        visible={widthPickerVisible}
        onPick={handleWidthPick}
        onClose={() => setWidthPickerVisible(false)}
      />

      <NamePrinterSheet
        visible={nameOpen}
        title={nameSheet.title}
        initialName={nameSheet.initialName}
        systemName={nameSheet.systemName}
        takenNames={nameSheet.takenNames}
        skipLabel={nameSheet.skipLabel}
        onSave={(name) => finishName(name)}
        onClose={() => finishName(null)}
      />

      <RolePickerSheet
        visible={rolePickerVisible}
        current={rolePickerCurrent}
        onPick={handleRolePick}
        onClose={() => setRolePickerVisible(false)}
      />
    </View>
  );
}

/** Partner's toggle look: orange track when on. Purely visual; the row is the button. */
function Toggle({ on }: { on: boolean }) {
  return (
    <View style={[styles.toggleTrack, on && styles.toggleTrackOn]}>
      <View style={[styles.toggleThumb, on && styles.toggleThumbOn]} />
    </View>
  );
}

/** Partner's red for the one destructive row. */
const DANGER = '#F87171';

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: QuinckleColors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md,
  },
  roundBtn: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surface, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  headerTitle: { ...Typography.title, color: QuinckleColors.textPrimary, paddingLeft: Spacing.xs, flex: 1 },

  scroll: { flex: 1 },
  scrollBody: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs },
  sectionLabel: { ...Typography.label, color: QuinckleColors.textSecondary, marginTop: Spacing.xl, marginBottom: Spacing.sm },
  card: {
    backgroundColor: QuinckleColors.surface, borderRadius: Radius.xl, overflow: 'hidden',
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  note: { ...Typography.caption, color: QuinckleColors.textTertiary, marginTop: Spacing.md, paddingHorizontal: Spacing.xs },
  dividerWide: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.borderSubtle, marginLeft: Spacing.lg + 42 + Spacing.md },
  dividerIcon: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.borderSubtle, marginLeft: Spacing.lg + 21 + Spacing.md },

  // Printer rows
  printerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingVertical: 14 },
  printerIcon: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surfaceElevated,
  },
  printerDot: {
    position: 'absolute', right: -1, bottom: -1, width: 12, height: 12, borderRadius: 6,
    borderWidth: 2.5, borderColor: QuinckleColors.surface,
  },
  printerName: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary },
  subOk: { color: QuinckleColors.success },
  subWarn: { color: QuinckleColors.warning },
  smallBtn: {
    height: 34, paddingHorizontal: 14, borderRadius: Radius.pill, justifyContent: 'center',
    backgroundColor: QuinckleColors.surfaceElevated,
  },
  smallBtnText: { fontSize: 13.5, fontWeight: '700', color: QuinckleColors.textPrimary },

  // Rows
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, minHeight: 52, paddingVertical: 12 },
  rowPressed: { backgroundColor: QuinckleColors.surfaceElevated },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...Typography.body, color: QuinckleColors.textPrimary },
  rowSub: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textTertiary, marginTop: 2 },
  linkText: { fontSize: 13.5, fontWeight: '600', color: QuinckleColors.primary },
  busy: { opacity: 0.6 },

  toggleTrack: { width: 46, height: 28, borderRadius: 14, padding: 3, justifyContent: 'center', backgroundColor: QuinckleColors.surfaceElevated },
  toggleTrackOn: { backgroundColor: QuinckleColors.primary },
  toggleThumb: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' },
  toggleThumbOn: { alignSelf: 'flex-end' },

  // Buttons
  mainBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    height: 50, borderRadius: Radius.pill, backgroundColor: QuinckleColors.primary,
  },
  mainBtnText: { fontSize: 15, fontWeight: '700', color: '#fff' },
  ghostBtn: {
    height: 50, paddingHorizontal: Spacing.xl, borderRadius: Radius.pill, justifyContent: 'center',
    backgroundColor: QuinckleColors.surfaceElevated,
  },
  ghostBtnText: { fontSize: 15, fontWeight: '700', color: QuinckleColors.textPrimary },

  // A: empty list
  empty: { alignItems: 'center', paddingHorizontal: Spacing.xl, paddingVertical: Spacing.xxl },
  emptyTitle: { ...Typography.bodyStrong, color: QuinckleColors.textPrimary },
  emptyText: { ...Typography.caption, color: QuinckleColors.textTertiary, textAlign: 'center', padding: Spacing.lg },
  emptyBtn: { alignSelf: 'stretch', marginTop: Spacing.sm },

  // B: this phone card
  hero: {
    backgroundColor: QuinckleColors.surface, borderRadius: Radius.xl, padding: Spacing.lg,
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  heroLabel: { ...Typography.caption, color: QuinckleColors.textSecondary },
  heroName: { fontSize: 24, fontWeight: '600', letterSpacing: -0.5, color: QuinckleColors.textPrimary, marginTop: 4 },
  heroNameOff: { color: QuinckleColors.textSecondary },
  heroStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 4 },
  heroDot: { width: 8, height: 8, borderRadius: 4 },
  heroStatusText: { ...Typography.caption, color: QuinckleColors.textSecondary, marginTop: 2 },
  heroBtns: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  heroBtnFlex: { flex: 1 },
  heroSingle: { marginTop: Spacing.lg },

  // Add-a-printer sheet
  sheetBody: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.md },
  sheetCard: { backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.lg, overflow: 'hidden' },
  scanHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: Spacing.lg, marginBottom: Spacing.sm },
  scanLabel: { marginTop: 0, marginBottom: 0 },
  netForm: { padding: Spacing.md, gap: Spacing.md },
  netFields: { flexDirection: 'row', gap: Spacing.sm },
  input: {
    height: 48, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    backgroundColor: QuinckleColors.surface, color: QuinckleColors.textPrimary, fontSize: 15,
    borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  inputIp: { flex: 1 },
  inputPort: { width: 90 },

  toast: {
    position: 'absolute', left: Spacing.xl, right: Spacing.xl,
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    borderRadius: Radius.lg, paddingHorizontal: Spacing.lg, paddingVertical: 12,
    backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  toastText: { ...Typography.caption, color: QuinckleColors.textPrimary, flex: 1 },
});
