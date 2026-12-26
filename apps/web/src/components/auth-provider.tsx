'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, apiFetch } from '@/lib/api';
import type { AuthUser } from '@/lib/types';

export interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<AuthUser | null>;
  logout: () => Promise<void>;
  demoLoginBuyer: () => Promise<AuthUser>;
  demoLoginOrganizer: () => Promise<AuthUser>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const data = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      if (mountedRef.current) {
        setUser(data.user);
        setError(null);
      }
      return data.user;
    } catch (err) {
      if (mountedRef.current) {
        if (err instanceof ApiError && err.status === 401) {
          setUser(null);
          setError(null);
        } else {
          setUser(null);
          setError(
            err instanceof Error ? err.message : 'Gagal memeriksa status akun.',
          );
        }
      }
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(async (): Promise<void> => {
    await apiFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' });
    if (mountedRef.current) {
      setUser(null);
      setError(null);
    }
  }, []);

  const demoLoginBuyer = useCallback(async (): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/demo/buyer', {
      method: 'POST',
    });
    if (mountedRef.current) {
      setUser(data.user);
      setError(null);
    }
    return data.user;
  }, []);

  const demoLoginOrganizer = useCallback(async (): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/demo/organizer', {
      method: 'POST',
    });
    if (mountedRef.current) {
      setUser(data.user);
      setError(null);
    }
    return data.user;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      error,
      refresh,
      logout,
      demoLoginBuyer,
      demoLoginOrganizer,
    }),
    [user, loading, error, refresh, logout, demoLoginBuyer, demoLoginOrganizer],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
