"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Lock, Eye, EyeOff, ShieldCheck, AlertTriangle, ArrowLeft } from "lucide-react";
import toast from "react-hot-toast";
import Logo from "@/components/Logo";
import Button from "@/components/ui/Button";
import { getSupabase } from "@/lib/supabase";
import * as backend from "@/lib/backend";

function RedefinirSenhaContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const demoToken = searchParams.get("demoToken") || undefined;

  const [senha, setSenha] = useState("");
  const [confirmarSenha, setConfirmarSenha] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [checking, setChecking] = useState(true);
  const [sessionReady, setSessionReady] = useState(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;

    const verifyRecovery = async () => {
      const sb = getSupabase();

      // Modo Demo
      if (!sb) {
        if (!demoToken) {
          if (active) {
            setLinkError("Link de recuperação inválido ou expirado.");
            setChecking(false);
          }
          return;
        }
        if (active) {
          setSessionReady(true);
          setChecking(false);
        }
        return;
      }

      try {
        const hashParams = new URLSearchParams(
          window.location.hash.replace(/^#/, "")
        );
        const errDesc =
          searchParams.get("error_description") ||
          hashParams.get("error_description") ||
          searchParams.get("error") ||
          hashParams.get("error");

        // 1. Verifica primeiro se a sessão já foi estabelecida pelo cliente Supabase
        // (ex.: detectSessionInUrl ou redirecionamento automático de PASSWORD_RECOVERY)
        const { data: initial } = await sb.auth.getSession();
        if (initial.session) {
          if (active) {
            setAccountEmail(initial.session.user?.email ?? null);
            setSessionReady(true);
            setChecking(false);
          }
          return;
        }

        if (errDesc) {
          if (active) {
            setLinkError(
              "Este link de recuperação expirou ou já foi utilizado. Solicite um novo link."
            );
            setChecking(false);
          }
          return;
        }

        const code = searchParams.get("code");
        const tokenHash = searchParams.get("token_hash");
        const type = searchParams.get("type");
        const accessToken = hashParams.get("access_token");
        const refreshToken = hashParams.get("refresh_token");

        if (code) {
          const { error } = await sb.auth.exchangeCodeForSession(code);
          if (error) {
            const { data: afterErr } = await sb.auth.getSession();
            if (!afterErr.session) throw error;
          }
        } else if (tokenHash && type === "recovery") {
          const { error } = await sb.auth.verifyOtp({
            token_hash: tokenHash,
            type: "recovery",
          });
          if (error) throw error;
        } else if (accessToken && refreshToken) {
          const { error } = await sb.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        }

        const { data } = await sb.auth.getSession();
        if (data.session) {
          if (active) {
            setAccountEmail(data.session.user?.email ?? null);
            setSessionReady(true);
            setChecking(false);
          }
          return;
        }

        // Aguarda evento PASSWORD_RECOVERY caso o cliente esteja processando a URL
        const { data: listener } = sb.auth.onAuthStateChange((event, session) => {
          if (!active) return;
          if (
            session &&
            (event === "PASSWORD_RECOVERY" ||
              event === "SIGNED_IN" ||
              event === "INITIAL_SESSION")
          ) {
            setAccountEmail(session.user?.email ?? null);
            setSessionReady(true);
            setChecking(false);
          }
        });
        unsubscribe = () => listener.subscription.unsubscribe();

        timeoutId = setTimeout(async () => {
          if (!active) return;
          const { data: retry } = await sb.auth.getSession();
          if (!active) return;
          if (retry.session) {
            setAccountEmail(retry.session.user?.email ?? null);
            setSessionReady(true);
          } else {
            setLinkError(
              "Link de recuperação inválido ou expirado. Solicite um novo e-mail."
            );
          }
          setChecking(false);
          unsubscribe?.();
        }, 1800);
      } catch {
        if (active) {
          setLinkError(
            "Este link de recuperação expirou ou já foi utilizado. Solicite um novo link."
          );
          setChecking(false);
        }
      }
    };

    verifyRecovery();
    return () => {
      active = false;
      if (timeoutId) clearTimeout(timeoutId);
      unsubscribe?.();
    };
  }, [demoToken, searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (senha.length < 8) {
      toast.error("A nova senha deve ter pelo menos 8 caracteres");
      return;
    }
    if (senha !== confirmarSenha) {
      toast.error("As senhas não conferem");
      return;
    }

    setLoading(true);
    try {
      await backend.completePasswordReset(senha, demoToken);
      toast.success("Senha alterada com sucesso! Faça login com a nova senha. ✅");
      router.push("/login");
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Erro ao redefinir senha";
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF9FB] flex flex-col">
      {/* Header */}
      <div className="bg-gradient-to-b from-purple-800 to-purple-700 px-5 pt-10 pb-8 text-center">
        <Link href="/" className="inline-block mb-6">
          <Logo size="lg" onDark />
        </Link>
        <h1 className="text-2xl font-black text-white mb-1 flex items-center justify-center gap-2">
          <ShieldCheck className="w-6 h-6 text-yellow-300" />
          Criar nova senha
        </h1>
        <p className="text-purple-200 text-sm">
          Escolha uma senha segura de no mínimo 8 caracteres
        </p>
      </div>

      {/* Body */}
      <div className="flex-1 px-5 py-8 max-w-md mx-auto w-full">
        {checking ? (
          <div className="bg-white rounded-3xl p-8 border border-gray-100 text-center flex flex-col items-center gap-3">
            <div className="animate-spin w-8 h-8 border-4 border-purple-600 border-t-transparent rounded-full" />
            <p className="text-sm font-medium text-gray-600">
              Validando seu link de recuperação...
            </p>
          </div>
        ) : linkError || !sessionReady ? (
          <div className="bg-white border-2 border-red-100 rounded-3xl p-6 text-center flex flex-col gap-4">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h2 className="font-black text-gray-900 text-lg">
                Link inválido ou expirado
              </h2>
              <p className="text-sm text-gray-600 mt-1">
                {linkError ||
                  "Não foi possível validar sua solicitação de recuperação."}
              </p>
            </div>
            <Link
              href="/esqueci-senha"
              className="w-full py-3.5 bg-purple-700 text-white font-bold rounded-2xl hover:bg-purple-800 transition-colors"
            >
              Solicitar novo link
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {accountEmail && (
              <div className="bg-purple-50 border border-purple-200 rounded-2xl px-4 py-3 text-xs text-purple-900">
                Redefinindo senha da conta: <strong>{accountEmail}</strong>
              </div>
            )}

            <div className="flex flex-col gap-1">
              <label className="text-sm font-semibold text-gray-700">
                Nova senha
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Mínimo 8 caracteres"
                  value={senha}
                  onChange={(e) => setSenha(e.target.value)}
                  className="w-full border-2 border-gray-200 bg-white rounded-2xl pl-10 pr-12 py-3 text-gray-900 text-base focus:outline-none focus:border-purple-600 transition-colors"
                  autoComplete="new-password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showPassword ? (
                    <EyeOff className="w-5 h-5" />
                  ) : (
                    <Eye className="w-5 h-5" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-sm font-semibold text-gray-700">
                Confirmar nova senha
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Repita a nova senha"
                  value={confirmarSenha}
                  onChange={(e) => setConfirmarSenha(e.target.value)}
                  className="w-full border-2 border-gray-200 bg-white rounded-2xl pl-10 pr-4 py-3 text-gray-900 text-base focus:outline-none focus:border-purple-600 transition-colors"
                  autoComplete="new-password"
                  required
                />
              </div>
            </div>

            <Button
              type="submit"
              loading={loading}
              fullWidth
              size="lg"
              className="mt-2"
            >
              Salvar nova senha ✅
            </Button>
          </form>
        )}

        <Link
          href="/login"
          className="mt-6 flex items-center justify-center gap-2 text-sm font-bold text-purple-700 hover:text-purple-900"
        >
          <ArrowLeft className="w-4 h-4" />
          Voltar para o login
        </Link>
      </div>
    </div>
  );
}

export default function RedefinirSenhaPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF9FB] flex items-center justify-center">
          <div className="animate-spin w-8 h-8 border-4 border-purple-600 border-t-transparent rounded-full" />
        </div>
      }
    >
      <RedefinirSenhaContent />
    </Suspense>
  );
}
