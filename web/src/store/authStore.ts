import { create } from 'zustand';
import { devLogin, getMe, logout } from '../api/auth';
import { ApiError } from '../api/http';
import type { UserDto } from '../types/telemetry';

interface AuthState {
  user: UserDto | null;
  loading: boolean;
  error: string | null;
  checkAuth: () => Promise<void>;
  devSignIn: (callsign?: string, asAdmin?: boolean) => Promise<void>;
  signOut: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,
  error: null,

  checkAuth: async () => {
    set({ loading: true, error: null });
    try {
      const user = await getMe();
      set({ user, loading: false, error: null });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        set({ user: null, loading: false, error: null });
      } else {
        set({
          user: null,
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to verify session',
        });
      }
    }
  },

  devSignIn: async (callsign?: string, asAdmin = true) => {
    set({ loading: true, error: null });
    try {
      const res = await devLogin({ callsign, asAdmin });
      set({ user: res.user, loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Dev login failed',
      });
    }
  },

  signOut: async () => {
    try {
      await logout();
    } catch {
      // Clear local state regardless of server cookie status
    }
    set({ user: null, error: null });
  },
}));
