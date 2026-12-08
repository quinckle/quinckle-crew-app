/**
 * Auto-lock for shared venue devices (station / shared tablet). The owner picks
 * per device: after every order, after 2 minutes idle (default), or never.
 * Personal phones and phone + OTP logins never auto-lock.
 *
 * Wraps the whole app: any touch anywhere restarts the idle timer.
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { AppState, View } from 'react-native';
import { useAuth } from '../../context/AuthContext';
import { onOrderPlaced } from '../../services/deviceSignals';

const IDLE_MS = 2 * 60 * 1000;
const AFTER_ORDER_MS = 1500; // let the "order placed" moment show first

export function AutoLockArea({ children }: { children: React.ReactNode }) {
  const { device, role, locked, lock } = useAuth();
  const active = !!device && device.kind !== 'PERSONAL' && role !== null && !locked;
  const mode = device?.autoLock ?? 'IDLE_2M';
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockRef = useRef(lock);
  lockRef.current = lock;

  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (active && mode === 'IDLE_2M') timer.current = setTimeout(() => lockRef.current(), IDLE_MS);
  }, [active, mode]);

  useEffect(() => {
    arm();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [arm]);

  useEffect(() => {
    if (!active || mode !== 'ORDER') return;
    return onOrderPlaced(() => { setTimeout(() => lockRef.current(), AFTER_ORDER_MS); });
  }, [active, mode]);

  // Timers don't run in the background: lock on return if it was away too long.
  useEffect(() => {
    if (!active || mode === 'NEVER') return;
    let awayAt = 0;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') awayAt = Date.now();
      else if (s === 'active' && awayAt) {
        if (Date.now() - awayAt > IDLE_MS) lockRef.current();
        else arm();
        awayAt = 0;
      }
    });
    return () => sub.remove();
  }, [active, mode, arm]);

  return (
    <View style={{ flex: 1 }} onTouchStart={active ? arm : undefined}>
      {children}
    </View>
  );
}
