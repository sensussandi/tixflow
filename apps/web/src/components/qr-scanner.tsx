'use client';

import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  QrCode,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { API_BASE_URL } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { CheckInVerifyResponse } from '@/lib/types';

export interface QrScannerProps {
  eventId: string;
  onCheckedIn?: (result: CheckInVerifyResponse) => void;
}

interface Html5QrcodeInstance {
  start: (
    cameraIdOrConfig: string | { facingMode: string },
    configuration: { fps?: number; qrbox?: { width: number; height: number } },
    qrCodeSuccessCallback: (decodedText: string) => void,
    qrCodeErrorCallback?: (errorMessage: string) => void,
  ) => Promise<null | void>;
  stop: () => Promise<void>;
  clear: () => void;
}

const SCAN_COOLDOWN_MS = 3500;

function playBeep(status: CheckInVerifyResponse['status']) {
  if (typeof window === 'undefined') {
    return;
  }
  const AudioCtx =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) {
    return;
  }

  try {
    const ctx = new AudioCtx();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.connect(gain);
    gain.connect(ctx.destination);

    const frequency =
      status === 'SUCCESS' ? 880 : status === 'ALREADY_USED' ? 440 : 220;
    const duration = status === 'SUCCESS' ? 0.14 : 0.24;

    oscillator.type = status === 'SUCCESS' ? 'sine' : 'triangle';
    oscillator.frequency.setValueAtTime(frequency, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

    oscillator.start();
    oscillator.stop(ctx.currentTime + duration);
    oscillator.onended = () => {
      void ctx.close();
    };
  } catch {
    // Ignore audio context restrictions in headless/locked browsers.
  }
}

export function QrScanner({ eventId, onCheckedIn }: QrScannerProps) {
  const rawId = useId();
  const readerElementId = `tixflow-qr-reader-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [manualCode, setManualCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckInVerifyResponse | null>(null);

  const scannerRef = useRef<Html5QrcodeInstance | null>(null);
  const inFlightRef = useRef(false);
  const recentScansRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  const soundEnabledRef = useRef(soundEnabled);
  const onCheckedInRef = useRef(onCheckedIn);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    onCheckedInRef.current = onCheckedIn;
  }, [onCheckedIn]);

  const stopCamera = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (!instance) {
      if (mountedRef.current) {
        setCameraActive(false);
      }
      return;
    }

    try {
      await instance.stop();
    } catch {
      // Ignore stop error if stream already ended.
    }
    try {
      instance.clear();
    } catch {
      // Ignore clear error.
    }

    if (mountedRef.current) {
      setCameraActive(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void stopCamera();
    };
  }, [stopCamera]);

  const verifyPayload = useCallback(
    async (
      payload: { qrPayload?: string; ticketCode?: string },
      source: 'camera' | 'manual',
    ) => {
      const dedupeKey = payload.qrPayload ?? payload.ticketCode ?? '';
      if (!dedupeKey || inFlightRef.current) {
        return;
      }

      if (source === 'camera') {
        const now = Date.now();
        const lastSeen = recentScansRef.current.get(dedupeKey);
        if (lastSeen && now - lastSeen < SCAN_COOLDOWN_MS) {
          return;
        }
        recentScansRef.current.set(dedupeKey, now);
      }

      inFlightRef.current = true;
      setVerifying(true);
      setRequestError(null);

      try {
        const response = await fetch(`${API_BASE_URL}/api/checkin/verify`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            eventId,
            ...payload,
          }),
        });

        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }

        if (
          body &&
          typeof body === 'object' &&
          'status' in body &&
          typeof (body as { status: unknown }).status === 'string'
        ) {
          const parsed = body as CheckInVerifyResponse;
          if (mountedRef.current) {
            setResult(parsed);
            if (source === 'manual') {
              setManualCode('');
            }
          }
          if (soundEnabledRef.current) {
            playBeep(parsed.status);
          }
          onCheckedInRef.current?.(parsed);
          return;
        }

        const errObj = (body ?? {}) as { message?: string; error?: string };
        const fallbackMsg =
          response.status === 429
            ? 'Terlalu banyak percobaan check-in. Tunggu beberapa detik.'
            : errObj.message ??
              errObj.error ??
              `Verifikasi gagal (status ${response.status}).`;

        if (mountedRef.current) {
          setRequestError(fallbackMsg);
        }
      } catch (err) {
        if (mountedRef.current) {
          setRequestError(
            err instanceof Error
              ? err.message
              : 'Gagal menghubungi server check-in.',
          );
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setVerifying(false);
        }
      }
    },
    [eventId],
  );

  const startCamera = async () => {
    if (cameraActive || cameraStarting) {
      return;
    }
    setCameraStarting(true);
    setCameraError(null);

    try {
      const { Html5Qrcode } = await import('html5-qrcode');
      const instance = new Html5Qrcode(readerElementId) as unknown as Html5QrcodeInstance;
      scannerRef.current = instance;

      await instance.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          void verifyPayload({ qrPayload: decodedText }, 'camera');
        },
        () => {
          // Ignore per-frame decode misses while camera scans continuously.
        },
      );

      if (mountedRef.current) {
        setCameraActive(true);
      } else {
        await stopCamera();
      }
    } catch {
      scannerRef.current = null;
      if (mountedRef.current) {
        setCameraActive(false);
        setCameraError(
          'Tidak dapat mengakses kamera perangkat. Pastikan izin kamera aktif atau gunakan input kode tiket manual di bawah.',
        );
      }
    } finally {
      if (mountedRef.current) {
        setCameraStarting(false);
      }
    }
  };

  const handleManualSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const normalized = manualCode.trim().toUpperCase();
    if (!normalized) {
      setRequestError('Masukkan kode tiket terlebih dahulu (contoh: TIX-XXXX-XXXX).');
      return;
    }
    await verifyPayload({ ticketCode: normalized }, 'manual');
  };

  return (
    <div className="space-y-5">
      <section
        aria-label="Pemindai QR Kamera"
        className="rounded-lg border-[1.5px] border-ink bg-surface p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-vermilion" aria-hidden="true" />
            <h2 className="font-display text-lg font-bold text-ink">
              Pemindai Gerbang QR
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              aria-pressed={soundEnabled}
              aria-label={soundEnabled ? 'Matikan suara bip' : 'Aktifkan suara bip'}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border border-border bg-muted px-3 text-xs font-semibold text-ink hover:border-ink"
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
              )}
              <span>{soundEnabled ? 'Suara Aktif' : 'Suara Mati'}</span>
            </button>

            {cameraActive ? (
              <button
                type="button"
                onClick={() => void stopCamera()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-ink bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion hover:border-vermilion"
              >
                <CameraOff className="h-4 w-4" aria-hidden="true" />
                <span>Hentikan Kamera</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void startCamera()}
                disabled={cameraStarting}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-vermilion px-4 text-sm font-bold text-surface hover:bg-vermilion-hover disabled:opacity-60"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                <span>{cameraStarting ? 'Membuka Kamera...' : 'Mulai Kamera'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-hidden rounded-md border border-border bg-muted">
          <div
            id={readerElementId}
            className={
              cameraActive || cameraStarting
                ? 'min-h-[260px] w-full'
                : 'h-0 w-full overflow-hidden'
            }
          />
          {!cameraActive && !cameraStarting && (
            <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 p-6 text-center">
              <Camera className="h-8 w-8 text-ink-secondary" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">
                Kamera belum aktif
              </p>
              <p className="max-w-sm text-xs text-ink-secondary">
                Tekan tombol &quot;Mulai Kamera&quot; untuk memindai QR e-ticket secara langsung, atau masukkan kode tiket secara manual di bawah.
              </p>
            </div>
          )}
        </div>

        {cameraError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-warn-ink/30 bg-warn-bg p-3 text-sm text-warn-ink"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{cameraError}</span>
          </div>
        )}
      </section>

      <section
        aria-label="Formulir verifikasi manual"
        className="rounded-lg border border-border bg-surface p-4 sm:p-5"
      >
        <form onSubmit={handleManualSubmit} className="space-y-3">
          <label
            htmlFor="manual-ticket-code"
            className="block text-sm font-semibold text-ink"
          >
            Kode Tiket Manual
          </label>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <input
              id="manual-ticket-code"
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="TIX-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              className="min-h-[44px] flex-1 rounded-md border border-border bg-canvas px-3.5 font-mono text-sm uppercase text-ink placeholder:text-ink-secondary/70 focus:border-ink"
            />
            <button
              type="submit"
              disabled={verifying}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-md bg-ink px-5 text-sm font-semibold text-surface transition-colors hover:bg-vermilion disabled:opacity-60"
            >
              {verifying ? 'Memverifikasi...' : 'Verifikasi Tiket'}
            </button>
          </div>
        </form>
      </section>

      {requestError && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border-2 border-error-ink bg-error-bg p-4 text-error-ink"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="text-sm font-medium">{requestError}</div>
        </div>
      )}

      {result && (
        <section
          role="status"
          aria-live="polite"
          data-testid="checkin-result-banner"
          data-checkin-status={result.status}
          className={`rounded-lg border-2 p-5 ${
            result.status === 'SUCCESS'
              ? 'border-success-ink bg-success-bg text-success-ink'
              : result.status === 'ALREADY_USED'
                ? 'border-warn-ink bg-warn-bg text-warn-ink'
                : 'border-error-ink bg-error-bg text-error-ink'
          }`}
        >
          {result.status === 'SUCCESS' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-6 w-6 shrink-0" aria-hidden="true" />
                <h3 className="font-display text-xl font-bold">
                  Check-in Berhasil
                </h3>
              </div>
              <dl className="grid grid-cols-1 gap-2 border-t border-success-ink/25 pt-3 text-sm text-ink sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-ink-secondary">Pemilik Tiket</dt>
                  <dd className="font-semibold">{result.ticket.ownerName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kode Tiket</dt>
                  <dd className="font-mono font-bold tabular-nums">
                    {result.ticket.ticketCode}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kategori / Tier</dt>
                  <dd className="font-medium">{result.ticket.tierName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kursi / Zona</dt>
                  <dd className="font-mono font-semibold">
                    {result.ticket.seatLabel ?? 'General / Kuota'}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {result.status === 'ALREADY_USED' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-6 w-6 shrink-0" aria-hidden="true" />
                <h3 className="font-display text-xl font-bold">
                  Tiket Sudah Digunakan
                </h3>
              </div>
              <p className="text-sm font-medium text-ink">
                Tercatat check-in pada:{' '}
                <span className="font-mono font-bold tabular-nums">
                  {result.checkedInAt
                    ? formatDateTime(result.checkedInAt)
                    : 'Waktu tidak tersedia'}
                </span>
              </p>
              <dl className="grid grid-cols-1 gap-2 border-t border-warn-ink/25 pt-3 text-sm text-ink sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-ink-secondary">Pemilik Tiket</dt>
                  <dd className="font-semibold">{result.ticket.ownerName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kode Tiket</dt>
                  <dd className="font-mono font-bold tabular-nums">
                    {result.ticket.ticketCode}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kategori / Tier</dt>
                  <dd className="font-medium">{result.ticket.tierName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kursi / Zona</dt>
                  <dd className="font-mono font-semibold">
                    {result.ticket.seatLabel ?? 'General / Kuota'}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {result.status === 'CANCELLED' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <XCircle className="h-6 w-6 shrink-0" aria-hidden="true" />
                <h3 className="font-display text-xl font-bold">
                  Tiket Dibatalkan
                </h3>
              </div>
              <p className="text-sm font-medium text-ink">
                Tiket ini telah dibatalkan oleh penyelenggara dan tidak berlaku untuk masuk.
              </p>
              <dl className="grid grid-cols-1 gap-2 border-t border-error-ink/25 pt-3 text-sm text-ink sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-ink-secondary">Pemilik Tiket</dt>
                  <dd className="font-semibold">{result.ticket.ownerName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-secondary">Kode Tiket</dt>
                  <dd className="font-mono font-bold tabular-nums">
                    {result.ticket.ticketCode}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {result.status === 'INVALID' && (
            <div className="space-y-2">
              <div className="flex items-center gap-2.5">
                <XCircle className="h-6 w-6 shrink-0" aria-hidden="true" />
                <h3 className="font-display text-xl font-bold">
                  Tiket Tidak Valid
                </h3>
              </div>
              <p className="text-sm font-medium text-ink">{result.message}</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
