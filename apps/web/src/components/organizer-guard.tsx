'use client';

import { AlertCircle, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useAuth } from './auth-provider';

export function OrganizerGuard({ children }: { children: ReactNode }) {
  const { user, loading, demoLoginOrganizer } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="space-y-4" aria-label="Memeriksa akses organizer">
        <div className="h-9 w-64 rounded bg-muted" />
        <div className="h-44 rounded-lg border border-border bg-surface" />
      </div>
    );
  }

  if (!user || user.role !== 'ORGANIZER') {
    const loginHref = `/login?next=${encodeURIComponent(pathname || '/organizer')}`;

    const handleDemoOrganizer = async () => {
      setSubmitting(true);
      setLoginError(null);
      try {
        await demoLoginOrganizer();
        router.refresh();
      } catch (err) {
        setLoginError(
          err instanceof Error
            ? err.message
            : 'Gagal masuk sebagai Demo Organizer.',
        );
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div className="mx-auto max-w-lg py-8">
        <section className="rounded-lg border-[1.5px] border-ink bg-surface p-6 space-y-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-vermilion" aria-hidden="true" />
            <div className="space-y-1">
              <h1 className="font-display text-2xl font-bold text-ink">
                {user ? 'Akses Khusus Organizer' : 'Masuk ke Dashboard Organizer'}
              </h1>
              <p className="text-sm text-ink-secondary">
                {user
                  ? `Anda sedang masuk sebagai Buyer (${user.email}). Beralih ke akun Organizer untuk mengelola event, meninjau order, dan memindai tiket.`
                  : 'Halaman ini hanya dapat diakses oleh akun Event Organizer.'}
              </p>
            </div>
          </div>

          {loginError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-error-ink/30 bg-error-bg p-3 text-sm text-error-ink"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{loginError}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={handleDemoOrganizer}
              disabled={submitting}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-5 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:opacity-60"
            >
              {submitting ? 'Memuat...' : 'Masuk sebagai Demo Organizer'}
            </button>
            <Link
              href={loginHref}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-ink bg-surface px-4 text-sm font-semibold text-ink hover:bg-muted"
            >
              Masuk dengan Akun Lain
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-medium text-ink-secondary hover:border-ink hover:text-ink"
            >
              Kembali ke Event
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return <>{children}</>;
}
