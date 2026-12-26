import type { Metadata } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans, Space_Grotesk } from 'next/font/google';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/components/auth-provider';
import { Navbar } from '@/components/navbar';
import './globals.css';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-space-grotesk',
  display: 'swap',
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plus-jakarta-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'TixFlow: Pemesanan Tiket Event & Konser',
  description:
    'Platform pemesanan tiket konser dan event dengan peta kursi real-time, reservasi sementara 10 menit, dan e-ticket QR.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="id"
      className={`${spaceGrotesk.variable} ${plusJakartaSans.variable} ${jetbrainsMono.variable}`}
    >
      <body className="flex min-h-dvh flex-col bg-canvas text-ink font-sans">
        <AuthProvider>
          <Navbar />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
            {children}
          </main>
          <footer className="mt-12 border-t border-border bg-muted">
            <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-6 text-sm text-ink-secondary sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div className="flex items-center gap-3">
                <span className="font-display font-bold tracking-tight text-ink">TixFlow</span>
                <span>Pemesanan tiket event dan konser.</span>
              </div>
              <span className="font-mono text-xs tabular-nums text-ink-secondary">
                Hold 10 menit · Maks 4 tiket/order
              </span>
            </div>
          </footer>
        </AuthProvider>
      </body>
    </html>
  );
}
