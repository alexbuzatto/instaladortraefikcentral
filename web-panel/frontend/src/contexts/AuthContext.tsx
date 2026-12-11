import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, api } from "../lib/api";
import type { User } from "../types";

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  needsSetup: boolean;
  refreshAuth: () => Promise<void>;
  setAuthenticatedUser: (u: User | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

async function retryOnceOnTransient<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return fn();
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    try {
      const setup = await retryOnceOnTransient(() => api.setupStatus());
      setNeedsSetup(setup.needs_setup);
      if (setup.needs_setup) {
        setUser(null);
      } else {
        try {
          const me = await retryOnceOnTransient(() => api.me());
          setUser(me);
        } catch {
          setUser(null);
        }
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const setAuthenticatedUser = (u: User | null) => {
    setUser(u);
    if (u) setNeedsSetup(false);
  };

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, needsSetup, refreshAuth, setAuthenticatedUser, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
