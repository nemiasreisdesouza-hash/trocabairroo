"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Mail, ArrowLeft, CheckCircle2, KeyRound } from "lucide-react";
import toast from "react-hot-toast";
import Logo from "@/components/Logo";
import Button from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import * as backend from "@/lib/backend";

function EsqueciSenhaContent() {
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [demoResetUrl, setDemoResetUrl] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    const prefill = searchParams.get("email");
    if (prefill) setEmail(prefill);
  }, [searchParams]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      toast.error("Informe o seu e-mail");
      return;
    }

    setLoading(true);
    try {
      const res = await backend.requestPasswordReset(email);
      setSent(true);
      setCooldown(60);
      if (res.demoResetUrl) {
        setDemoResetUrl(res.demoResetUrl);
      }
      toast.success("Solicitação enviada! Verifique seu e-mail. 📧");
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Erro ao solicitar recuperação";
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
          <KeyRound className="w-6 h-6 text-yellow-300" />
          Recuperar senha
        </h1>
        <p className="text-purple-200 text-sm">
          Enviaremos um link para você criar uma nova senha
        </p>
      </div>

      {/* Body */}
      <div className="flex-1 px-5 py-8 max-w-md mx-auto w-full">
        {!sent ? (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <Input
              label="Email da conta"
              type="email"
              placeholder="seu@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              icon={<Mail className="w-5 h-5" />}
              autoComplete="email"
              required
            />

            <Button
              type="submit"
              loading={loading}
              fullWidth
              size="lg"
              className="mt-2"
            >
              Enviar link de recuperação
            </Button>
          </form>
        ) : (
          <div className="bg-white border-2 border-purple-100 rounded-3xl p-6 text-center shadow-sm flex flex-col gap-4">
            <div className="w-14 h-14 rounded-full bg-green-100 text-green-600 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <h2 className="text-lg font-black text-gray-900">
                Verifique seu e-mail
              </h2>
              <p className="text-sm text-gray-600 mt-1">
                Se houver uma conta cadastrada para{" "}
                <strong className="text-gray-900">{email}</strong>, enviamos um
                link para redefinir sua senha.
              </p>
              <p className="text-xs text-gray-500 mt-2">
                Não recebeu? Confira a caixa de Spam ou Promoções.
              </p>
            </div>

            {demoResetUrl && (
              <div className="bg-purple-50 border border-purple-200 rounded-2xl p-3 text-left">
                <p className="text-xs font-bold text-purple-800 mb-2">
                  Modo Demo: link de redefinição simulado
                </p>
                <Link
                  href={demoResetUrl}
                  className="inline-flex items-center justify-center w-full py-2.5 px-3 bg-purple-700 text-white text-xs font-bold rounded-xl hover:bg-purple-800"
                >
                  Abrir página de nova senha →
                </Link>
              </div>
            )}

            <Button
              type="button"
              variant="secondary"
              loading={loading}
              disabled={cooldown > 0}
              onClick={handleSubmit}
              fullWidth
            >
              {cooldown > 0
                ? `Reenviar em ${cooldown}s`
                : "Reenviar e-mail de recuperação"}
            </Button>
          </div>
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

export default function EsqueciSenhaPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF9FB] flex items-center justify-center">
          <div className="animate-spin w-8 h-8 border-4 border-purple-600 border-t-transparent rounded-full" />
        </div>
      }
    >
      <EsqueciSenhaContent />
    </Suspense>
  );
}
