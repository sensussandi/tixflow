'use client';

import { LogOut, Menu, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAuth } from './auth-provider';

type PendingAction = 'buyer' | 'organizer' | 'logout' | null;

function TixFlowMark() {
  return (
    <svg
      width="22"
      height="16"
      viewBox="0 0 22 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M1 2.5C1 1.67 1.67 1 2.5 1H19.5C20.33 1 21 1.67 21 2.5V5.75C19.76 5.75 18.75 6.76 18.75 8C18.75 9.24 19.76 10.25 21 10.25V13.5C21 14.33 20.33 15 19.5 15H2.5C1.67 15 1 14.33 1 13.5V10.25C2.24 10.25 3.25 9.24 3.25 8C3.25 6.76 2.24 5.75 1 5.75V2.5Z"
        fill="#141413"
      />
      <line
        x1="7.5"
        y1="3.5"
        x2="7.5"
        y2="12.5"
        stroke="#FAFAF7"
        strokeWidth="1.5"
        strokeDasharray="2 2"
      />
      <rect x="10.5" y="5.5" width="5.5" height="5" rx="0.75" fill="#D93829" />
    </svg>
  );
}

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, logout, demoLoginBuyer, demoLoginOrganizer } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const handleDemoBuyer = async () => {
    setPending('buyer');
    setActionError(null);
    try {
      await demoLoginBuyer();
      setMobileOpen(false);
      router.refresh();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Gagal masuk sebagai Demo Buyer.',
      );
    } finally {
      setPending(null);
    }
  };

  const handleDemoOrganizer = async () => {
    setPending('organizer');
    setActionError(null);
    try {
      await demoLoginOrganizer();
      setMobileOpen(false);
      router.refresh();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Gagal masuk sebagai Demo Organizer.',
      );
    } finally {
      setPending(null);
    }
  };

  const handleLogout = async () => {
    setPending('logout');
    setActionError(null);
    try {
      await logout();
      setMobileOpen(false);
      router.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gagal keluar dari akun.');
    } finally {
      setPending(null);
    }
  };

  const isEventsActive = pathname === '/' || pathname.startsWith('/events/');
  const isTicketsActive = pathname.startsWith('/tickets');
  const isOrganizerActive = pathname.startsWith('/organizer');

  const navLinkClass = (active: boolean) =>
    `inline-flex min-h-[40px] items-center border-b-2 px-1 text-sm transition-colors ${
      active
        ? 'border-vermilion font-semibold text-ink'
        : 'border-transparent font-medium text-ink-secondary hover:text-ink'
    }`;

  return (
    <header className="border-b border-border bg-canvas">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="inline-flex min-h-[40px] items-center gap-2 font-display text-lg font-bold tracking-tight text-ink"
          >
            <TixFlowMark />
            <span>TixFlow</span>
          </Link>

          <nav aria-label="Navigasi utama" className="hidden items-center gap-5 md:flex">
            <Link href="/" className={navLinkClass(isEventsActive)}>
              Event
            </Link>
            {user?.role === 'BUYER' && (
              <Link href="/tickets" className={navLinkClass(isTicketsActive)}>
                Tiket Saya
              </Link>
            )}
            {user?.role === 'ORGANIZER' && (
              <Link href="/organizer" className={navLinkClass(isOrganizerActive)}>
                Dashboard EO
              </Link>
            )}
          </nav>
        </div>

        <div className="hidden items-center gap-2 md:flex">
          {loading ? (
            <div className="h-9 w-40 rounded-md border border-border bg-muted" aria-hidden="true" />
          ) : user ? (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 text-right">
                <span className="max-w-[160px] truncate text-sm font-medium text-ink">
                  {user.name}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ${
                    user.role === 'ORGANIZER'
                      ? 'border-ink bg-ink text-surface'
                      : 'border-border bg-muted text-ink'
                  }`}
                >
                  {user.role === 'ORGANIZER' ? 'EO' : 'Buyer'}
                  {user.isEphemeral ? ' · Demo' : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                disabled={pending !== null}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-muted disabled:opacity-60"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>{pending === 'logout' ? 'Keluar...' : 'Keluar'}</span>
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={handleDemoBuyer}
                disabled={pending !== null}
                className="inline-flex min-h-[40px] items-center rounded-md border border-ink bg-surface px-3 text-sm font-semibold text-ink transition-colors hover:bg-muted disabled:opacity-60"
              >
                {pending === 'buyer' ? 'Memuat...' : 'Demo Buyer'}
              </button>
              <button
                type="button"
                onClick={handleDemoOrganizer}
                disabled={pending !== null}
                className="inline-flex min-h-[40px] items-center rounded-md border border-border bg-muted px-3 text-sm font-semibold text-ink transition-colors hover:border-ink disabled:opacity-60"
              >
                {pending === 'organizer' ? 'Memuat...' : 'Demo Organizer'}
              </button>
              <Link
                href="/login"
                className="inline-flex min-h-[40px] items-center rounded-md bg-ink px-3.5 text-sm font-semibold text-surface transition-colors hover:bg-vermilion"
              >
                Masuk
              </Link>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav-panel"
          aria-label={mobileOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
          className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border bg-surface text-ink md:hidden"
        >
          {mobileOpen ? (
            <X className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Menu className="h-5 w-5" aria-hidden="true" />
          )}
        </button>
      </div>

      {mobileOpen && (
        <div
          id="mobile-nav-panel"
          className="border-t border-border bg-surface px-4 py-4 md:hidden"
        >
          <nav aria-label="Navigasi seluler" className="flex flex-col gap-1">
            <Link
              href="/"
              className={`inline-flex min-h-[44px] items-center rounded-md px-3 text-sm ${
                isEventsActive
                  ? 'bg-muted font-semibold text-ink'
                  : 'font-medium text-ink-secondary hover:bg-muted hover:text-ink'
              }`}
            >
              Event
            </Link>
            {user?.role === 'BUYER' && (
              <Link
                href="/tickets"
                className={`inline-flex min-h-[44px] items-center rounded-md px-3 text-sm ${
                  isTicketsActive
                    ? 'bg-muted font-semibold text-ink'
                    : 'font-medium text-ink-secondary hover:bg-muted hover:text-ink'
                }`}
              >
                Tiket Saya
              </Link>
            )}
            {user?.role === 'ORGANIZER' && (
              <Link
                href="/organizer"
                className={`inline-flex min-h-[44px] items-center rounded-md px-3 text-sm ${
                  isOrganizerActive
                    ? 'bg-muted font-semibold text-ink'
                    : 'font-medium text-ink-secondary hover:bg-muted hover:text-ink'
                }`}
              >
                Dashboard EO
              </Link>
            )}
          </nav>

          <div className="ticket-perforation my-4" aria-hidden="true" />

          {user ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-ink">{user.name}</span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase ${
                    user.role === 'ORGANIZER'
                      ? 'border-ink bg-ink text-surface'
                      : 'border-border bg-muted text-ink'
                  }`}
                >
                  {user.role === 'ORGANIZER' ? 'EO' : 'Buyer'}
                  {user.isEphemeral ? ' · Demo' : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                disabled={pending !== null}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-muted disabled:opacity-60"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>{pending === 'logout' ? 'Keluar...' : 'Keluar'}</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handleDemoBuyer}
                disabled={pending !== null}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-ink bg-surface px-4 text-sm font-semibold text-ink hover:bg-muted disabled:opacity-60"
              >
                {pending === 'buyer' ? 'Memuat...' : 'Demo Buyer'}
              </button>
              <button
                type="button"
                onClick={handleDemoOrganizer}
                disabled={pending !== null}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-border bg-muted px-4 text-sm font-semibold text-ink hover:border-ink disabled:opacity-60"
              >
                {pending === 'organizer' ? 'Memuat...' : 'Demo Organizer'}
              </button>
              <Link
                href="/login"
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion"
              >
                Masuk atau Daftar
              </Link>
            </div>
          )}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="border-t border-error-ink/25 bg-error-bg px-4 py-2 text-sm text-error-ink"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 sm:px-2">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Tutup pesan kesalahan"
              className="inline-flex h-8 w-8 items-center justify-center rounded border border-error-ink/30 text-error-ink hover:bg-surface"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
