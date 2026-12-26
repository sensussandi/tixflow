'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { formatCountdown } from '@/lib/format';

export interface CountdownTimerProps {
  expiresAt: string;
  serverTime: string;
  onExpire?: () => void;
  className?: string;
}

const URGENCY_THRESHOLD_MS = 120_000;

export function CountdownTimer({
  expiresAt,
  serverTime,
  onExpire,
  className,
}: CountdownTimerProps) {
  const anchor = useMemo(() => {
    const expiresMs = Date.parse(expiresAt);
    const serverMs = Date.parse(serverTime);
    const clientAtMount = Date.now();
    const offsetMs = Number.isFinite(serverMs) ? serverMs - clientAtMount : 0;
    return {
      key: `${expiresAt}|${serverTime}`,
      expiresMs,
      offsetMs,
    };
  }, [expiresAt, serverTime]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const onExpireRef = useRef(onExpire);
  const firedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    setNowMs(Date.now());
  }, [anchor]);

  const remainingMs = Number.isFinite(anchor.expiresMs)
    ? Math.max(0, anchor.expiresMs - (nowMs + anchor.offsetMs))
    : 0;

  const isExpired = remainingMs <= 0;
  const isUrgent = remainingMs < URGENCY_THRESHOLD_MS;

  useEffect(() => {
    if (isExpired) {
      if (firedKeyRef.current !== anchor.key) {
        firedKeyRef.current = anchor.key;
        onExpireRef.current?.();
      }
      return;
    }

    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(timerId);
    };
  }, [isExpired, anchor.key]);

  return (
    <span
      role="timer"
      aria-live="off"
      data-urgent={isUrgent ? 'true' : 'false'}
      className={`inline-flex items-center font-mono font-bold tabular-nums ${
        isUrgent ? 'text-vermilion' : 'text-ink'
      }${className ? ` ${className}` : ''}`}
    >
      {formatCountdown(remainingMs)}
    </span>
  );
}
