"use client";

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from "react";
import * as backend from "@/lib/backend";
import { getSupabase } from "@/lib/supabase";
import type { AuthUser } from "@/lib/types";
import type { RegisterInput } from "@/lib/backend";

type AuthContextType = {
  user: AuthUser | null;
  loading: boolean;
  demoMode: boolean;
  login: (email: string, senha: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  register: (data: RegisterInput) => Promise<backend.RegisterResult>;
  refreshUser: () => Promise<void>;
  /**
   * CORREÇÃO DO BUG DO AVATAR: atualiza o usuário em memória
   * imediatamente (Header/Menu sincronizam na hora) e mantém
   * o perfil persistido em sincronia.
   */
  applyUserUpdate: (user: AuthUser) => void;
};

const AuthContext = createContext<AuthContextType | null>(null);

export const PROFILE_UPDATED_EVENT = "trocabairro:profile-updated";
const RECOVERY_REQUESTED_KEY = "trocabairro:recovery_requested_at";
const RECOVERY_MODE_KEY = "trocabairro:password_recovery";

function isRecentRecoveryRequest(): boolean {
  try {
    const raw = localStorage.getItem(RECOVERY_REQUESTED_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < 60 * 60 * 1000;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const current = await backend.getCurrentUser();
      setUser(current ? { ...current } : null);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    let active = true;

    // Detecta retorno do link "Reset senha" do Supabase mesmo quando o Supabase
    // redireciona para "/" (Site URL) em vez de "/redefinir-senha"
    try {
      const hash = window.location.hash || "";
      const search = window.location.search || "";
      const pathname = window.location.pathname || "/";
      const isRecoveryUrl =
        hash.includes("type=recovery") ||
        search.includes("type=recovery") ||
        (pathname === "/" && search.includes("code=") && isRecentRecoveryRequest());

      if (isRecoveryUrl) {
        sessionStorage.setItem(RECOVERY_MODE_KEY, "1");
        if (pathname !== "/redefinir-senha") {
          window.location.replace(`/redefinir-senha${search}${hash}`);
          return () => {
            active = false;
          };
        }
      }
    } catch {}

    // Registra listener antes de getCurrentUser() para capturar PASSWORD_RECOVERY
    const sb = getSupabase();
    const authSubscription = sb?.auth.onAuthStateChange((event) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY") {
        try {
          sessionStorage.setItem(RECOVERY_MODE_KEY, "1");
        } catch {}
        if (window.location.pathname !== "/redefinir-senha") {
          window.location.replace("/redefinir-senha");
          return;
        }
      }
      if (event === "SIGNED_OUT") {
        setUser(null);
      } else if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
        refreshUser();
      }
    });

    // 🚨 LOADING À PROVA DE TUDO: try/catch/finally garante que
    // setLoading(false) roda OBRIGATORIAMENTE em qualquer cenário
    // (storage bloqueado, rede caindo, erro inesperado). O app
    // nunca fica preso na tela de carregamento.
    const boot = async () => {
      try {
        const current = await backend.getCurrentUser();
        if (active) setUser(current ? { ...current } : null);
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    };
    boot();
    // Sincroniza Header/Menu quando o perfil muda em outra página
    // (ex.: troca de foto de perfil no /perfil/editar)
    const onProfileUpdated = () => {
      refreshUser();
    };
    window.addEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
    return () => {
      active = false;
      authSubscription?.data.subscription.unsubscribe();
      window.removeEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
    };
  }, [refreshUser]);

  const login = async (email: string, senha: string): Promise<AuthUser> => {
    const logged = await backend.login(email, senha);
    setUser({ ...logged });
    return logged;
  };

  const logout = async () => {
    await backend.logout();
    setUser(null);
    window.location.href = "/";
  };

  const register = async (data: RegisterInput) => {
    const result = await backend.register(data);
    if (result.user) setUser({ ...result.user });
    return result;
  };

  const applyUserUpdate = (updated: AuthUser) => {
    setUser({ ...updated });
    // Garante que outros componentes (Header, BottomNav) também
    // se atualizem mesmo estando em outra árvore de componentes:
    window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        demoMode: backend.appMode() === "demo",
        login,
        logout,
        register,
        refreshUser,
        applyUserUpdate,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
