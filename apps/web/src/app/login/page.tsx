'use client';

import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { ApiError, apiFetch } from '@/lib/api';
import type { AuthUser } from '@/lib/types';

type AuthMode = 'login' | 'register';

function getSafeNextPath(raw: string | null): string {
  if (!raw) {
    return '/';
  }
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return '/';
  }
  return raw;
}

function resolveRedirectTarget(role: AuthUser['role'], nextPath: string): string {
  if (role === 'ORGANIZER' && nextPath === '/') {
    return '/organizer';
  }
  return nextPath;
}

function LoginFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = getSafeNextPath(searchParams.get('next'));
  const { user, refresh, demoLoginBuyer, demoLoginOrganizer } = useAuth();
  const redirectedRef = useRef(false);

  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState<'buyer' | 'organizer' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (user && !submitting && !demoLoading && !redirectedRef.current) {
      redirectedRef.current = true;
      router.replace(resolveRedirectTarget(user.role, nextPath));
    }
  }, [user, submitting, demoLoading, nextPath, router]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    if (mode === 'register' && name.trim().length < 2) {
      setErrorMessage('Nama lengkap minimal 2 karakter.');
      return;
    }
    if (!email.trim()) {
      setErrorMessage('Email wajib diisi.');
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setErrorMessage('Kata sandi minimal 8 karakter.');
      return;
    }
    if (!password) {
      setErrorMessage('Kata sandi wajib diisi.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login'
          ? { email: email.trim(), password }
          : { name: name.trim(), email: email.trim(), password };

      const data = await apiFetch<{ user: AuthUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });

      await refresh();
      redirectedRef.current = true;
      router.push(resolveRedirectTarget(data.user.role, nextPath));
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Tidak dapat terhubung ke server. Silakan coba lagi.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemo = async (role: 'buyer' | 'organizer') => {
    setDemoLoading(role);
    setErrorMessage(null);
    try {
      const authedUser =
        role === 'buyer' ? await demoLoginBuyer() : await demoLoginOrganizer();
      redirectedRef.current = true;
      router.push(resolveRedirectTarget(authedUser.role, nextPath));
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Gagal masuk dengan akun demo.',
      );
    } finally {
      setDemoLoading(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md py-4 sm:py-8">
      <div className="mb-6 text-center">
        <h1 className="font-display text-3xl font-bold tracking-tight text-ink">
          {mode === 'login' ? 'Masuk ke TixFlow' : 'Buat Akun Pembeli'}
        </h1>
        <p className="mt-1.5 text-sm text-ink-secondary">
          {nextPath !== '/'
            ? 'Masuk untuk mengunci kursi pilihan Anda selama 10 menit.'
            : 'Kelola pesanan dan akses e-ticket QR Anda.'}
        </p>
      </div>

      <div className="rounded-lg border-[1.5px] border-ink bg-surface p-5 sm:p-6">
        <div
          role="tablist"
          aria-label="Mode autentikasi"
          className="mb-5 grid grid-cols-2 rounded-md border border-border bg-muted p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => {
              setMode('login');
              setErrorMessage(null);
            }}
            className={`min-h-[40px] rounded text-sm font-semibold transition-colors ${
              mode === 'login'
                ? 'bg-surface text-ink'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Masuk
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => {
              setMode('register');
              setErrorMessage(null);
            }}
            className={`min-h-[40px] rounded text-sm font-semibold transition-colors ${
              mode === 'register'
                ? 'bg-surface text-ink'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Daftar
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-md border border-error-ink/30 bg-error-bg px-3.5 py-2.5 text-sm text-error-ink"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {mode === 'register' && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-name"
                className="block text-sm font-semibold text-ink"
              >
                Nama Lengkap
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nama lengkap sesuai identitas"
                className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="auth-email"
              className="block text-sm font-semibold text-ink"
            >
              Email
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@example.com"
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="auth-password"
              className="block text-sm font-semibold text-ink"
            >
              Kata Sandi
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                mode === 'register' ? 'Minimal 8 karakter' : 'Masukkan kata sandi'
              }
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || demoLoading !== null}
            className="inline-flex min-h-[46px] w-full items-center justify-center rounded-md bg-vermilion px-4 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:bg-sold-bg disabled:text-sold-ink"
          >
            {submitting
              ? 'Memproses...'
              : mode === 'login'
                ? 'Masuk'
                : 'Daftar Akun Buyer'}
          </button>
        </form>

        <div className="ticket-perforation my-6" aria-hidden="true" />

        <div className="space-y-3">
          <div>
            <h2 className="font-display text-sm font-bold text-ink">
              Akses Demo Cepat
            </h2>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Coba alur penuh tanpa registrasi. Demo Buyer membuat sesi unik agar antar tab tidak saling bentrok.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => void handleDemo('buyer')}
              disabled={submitting || demoLoading !== null}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-ink bg-surface px-3 text-sm font-semibold text-ink hover:bg-muted disabled:opacity-60"
            >
              {demoLoading === 'buyer' ? 'Memuat...' : 'Demo Buyer'}
            </button>
            <button
              type="button"
              onClick={() => void handleDemo('organizer')}
              disabled={submitting || demoLoading !== null}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-muted px-3 text-sm font-semibold text-ink hover:border-ink disabled:opacity-60"
            >
              {demoLoading === 'organizer' ? 'Memuat...' : 'Demo Organizer'}
            </button>
          </div>
        </div>
      </div>

      <p className="mt-5 text-center text-sm text-ink-secondary">
        <Link href="/" className="font-semibold text-ink underline underline-offset-4 hover:text-vermilion">
          Kembali ke daftar event
        </Link>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md py-8">
          <div className="h-96 rounded-lg border border-border bg-surface" />
        </div>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}
