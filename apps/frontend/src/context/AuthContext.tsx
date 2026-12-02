import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { api } from '../lib/api';

export type Role = 'CITIZEN' | 'AUTHORITY' | 'WORKER' | 'ADMIN';
export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  departmentId?: string | null;
  department?: { name: string; code: string } | null;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  loginWithGoogle: (idToken: string) => Promise<User>;
  register: (payload: { email: string; password: string; fullName: string; phone?: string }) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

function getInitialUser(): User | null {
  if (import.meta.env.DEV) {
    const previewRole = new URLSearchParams(window.location.search).get('preview');
    if (previewRole === 'citizen') {
      return {
        id: 'citizen-preview',
        email: 'citizen-preview@example.test',
        fullName: 'Citizen Preview',
        role: 'CITIZEN',
      };
    }
    if (previewRole === 'admin') {
      return {
        id: 'admin-preview',
        email: 'admin-preview@example.test',
        fullName: 'Admin Preview',
        role: 'ADMIN',
      };
    }
  }

  const saved = localStorage.getItem('civicfix_user');
  return saved ? JSON.parse(saved) : null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(getInitialUser);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('civicfix_access');
    if (!token) {
      setLoading(false);
      return;
    }
    api.get('/auth/me')
      .then(({ data }) => {
        setUser(data.data);
        localStorage.setItem('civicfix_user', JSON.stringify(data.data));
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const persist = (payload: any) => {
    setUser(payload.user);
    localStorage.setItem('civicfix_user', JSON.stringify(payload.user));
    localStorage.setItem('civicfix_access', payload.tokens.accessToken);
    localStorage.setItem('civicfix_refresh', payload.tokens.refreshToken);
    return payload.user as User;
  };

  const login = async (email: string, password: string) => {
    const { data } = await api.post('/auth/login', { email, password });
    return persist(data.data);
  };
  const loginWithGoogle = async (idToken: string) => {
    const { data } = await api.post('/auth/google', { idToken });
    return persist(data.data);
  };
  const register = async (payload: { email: string; password: string; fullName: string; phone?: string }) => {
    const { data } = await api.post('/auth/register', payload);
    return persist(data.data);
  };
  const logout = async () => {
    const refreshToken = localStorage.getItem('civicfix_refresh');
    if (refreshToken) await api.post('/auth/logout', { refreshToken }).catch(() => undefined);
    setUser(null);
    ['civicfix_access', 'civicfix_refresh', 'civicfix_user'].forEach((key) => localStorage.removeItem(key));
  };

  return <AuthContext.Provider value={{ user, loading, login, loginWithGoogle, register, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
