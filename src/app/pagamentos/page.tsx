"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  XCircle,
  Zap,
  Sparkles,
  Copy,
  Check,
  ExternalLink,
} from "lucide-react";
import AppLayout from "@/components/layout/AppLayout";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import Modal from "@/components/ui/Modal";
import PixCopyBox from "@/components/payments/PixCopyBox";
import { useAuth } from "@/contexts/AuthContext";
import * as backend from "@/lib/backend";
import type { UserAd } from "@/lib/backend";
import type { Subscription } from "@/lib/types";
import { getPlanDisplayName, type PaymentGatewayStatus } from "@/lib/payments";
import { fetchPaymentGatewayStatus, requestPaidFeature } from "@/lib/payment-client";
import { timeAgo } from "@/lib/utils";
import toast from "react-hot-toast";

type FilterTab = "todos" | "pendente" | "concluido" | "outros";

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function PagamentosPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [subs, setSubs] = useState<Subscription[]>([]);
  const [adTitles, setAdTitles] = useState<Record<string, string>>({});
  const [gatewayStatus, setGatewayStatus] = useState<PaymentGatewayStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<FilterTab>("todos");
  const [cancelTarget, setCancelTarget] = useState<Subscription | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [expandedPixId, setExpandedPixId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [returnBanner, setReturnBanner] = useState<string | null>(null);

  const loadData = useCallback(
    async (silent = false) => {
      if (!user) return;
      if (!silent) setLoading(true);
      else setRefreshing(true);

      try {
        const [userSubs, userAds, gw] = await Promise.all([
          backend.listSubscriptions(user.id),
          backend.listUserAds(user.id).catch(() => [] as UserAd[]),
          fetchPaymentGatewayStatus(),
        ]);
        setSubs(userSubs);
        const map: Record<string, string> = {};
        for (const a of userAds) map[a.id] = a.titulo;
        setAdTitles(map);
        setGatewayStatus(gw);
      } catch {
        toast.error("Erro ao carregar pagamentos");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user]
  );

  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search).get("pagamento");
      if (p === "sucesso") {
        setReturnBanner("sucesso");
        toast.success("Pagamento processado! Confira o status abaixo.");
      } else if (p === "pendente") {
        setReturnBanner("pendente");
      } else if (p === "falha" || p === "cancelado") {
        setReturnBanner("falha");
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    loadData();
  }, [user, authLoading, router, loadData]);

  useEffect(() => {
    if (!user) return;
    const onStore = (e: Event) => {
      const det = (e as CustomEvent)?.detail || {};
      if (det.entity === "subscription") {
        loadData(true);
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === "trocabairro:demo:signal") {
        loadData(true);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        loadData(true);
      }
    };

    window.addEventListener("trocabairro:store", onStore);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("trocabairro:store", onStore);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, loadData]);

  const pendingSubs = useMemo(
    () => subs.filter((s) => s.status === "pendente"),
    [subs]
  );

  const completedSubs = useMemo(
    () => subs.filter((s) => s.status === "ativo"),
    [subs]
  );

  const otherSubs = useMemo(
    () => subs.filter((s) => s.status === "expirado" || s.status === "cancelado"),
    [subs]
  );

  const pendingTotal = useMemo(
    () => pendingSubs.reduce((acc, s) => acc + (s.valor || 0), 0),
    [pendingSubs]
  );

  const filteredSubs = useMemo(() => {
    if (filter === "pendente") return pendingSubs;
    if (filter === "concluido") return completedSubs;
    if (filter === "outros") return otherSubs;
    return subs;
  }, [filter, subs, pendingSubs, completedSubs, otherSubs]);

  const handleQuickCopyPix = async (subId: string) => {
    const key = gatewayStatus?.pixKey;
    if (!key) {
      setExpandedPixId((cur) => (cur === subId ? null : subId));
      return;
    }
    try {
      await navigator.clipboard.writeText(key);
      setCopiedId(subId);
      toast.success("Chave PIX copiada! Cole no app do seu banco.");
      setTimeout(() => setCopiedId((prev) => (prev === subId ? null : prev)), 3000);
    } catch {
      setExpandedPixId(subId);
      toast("Toque no botão abaixo para copiar a chave PIX.");
    }
  };

  const handleRetryOnline = async (sub: Subscription) => {
    if (!user) return;
    setRetryingId(sub.id);
    try {
      await requestPaidFeature(user.id, sub.plano, sub.adId, sub.id);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro ao abrir pagamento online";
      toast.error(msg);
    } finally {
      setRetryingId(null);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await backend.updateSubscriptionStatus(cancelTarget.id, "cancelado");
      setSubs((prev) =>
        prev.map((s) => (s.id === cancelTarget.id ? { ...s, status: "cancelado" } : s))
      );
      setCancelTarget(null);
      toast.success("Solicitação cancelada.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro ao cancelar solicitação";
      toast.error(msg);
    } finally {
      setCancelling(false);
    }
  };

  if (authLoading) {
    return (
      <AppLayout>
        <div className="min-h-[60vh] flex items-center justify-center">
          <div className="animate-spin w-8 h-8 border-4 border-purple-600 border-t-transparent rounded-full" />
        </div>
      </AppLayout>
    );
  }

  if (!user) return null;

  return (
    <AppLayout>
      <div className="px-4 py-4 max-w-2xl mx-auto w-full flex flex-col gap-5">
        {/* Topo */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => router.back()}
              className="w-10 h-10 rounded-full bg-white border border-gray-200 flex items-center justify-center hover:bg-gray-50"
              aria-label="Voltar"
            >
              <ArrowLeft className="w-5 h-5 text-gray-700" />
            </button>
            <div>
              <h1 className="text-xl font-black text-gray-900 flex items-center gap-2">
                Meus Pagamentos <span>💳</span>
              </h1>
              <p className="text-xs text-gray-500">
                Status dos seus planos, impulsionamentos e chave PIX
              </p>
            </div>
          </div>

          <button
            onClick={() => loadData(true)}
            disabled={refreshing}
            className="px-3 py-2 rounded-xl bg-white border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 flex items-center gap-1.5 disabled:opacity-60"
            title="Atualizar status dos pagamentos"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Atualizar</span>
          </button>
        </div>

        {/* Banner de retorno do gateway */}
        {returnBanner === "sucesso" && (
          <div className="bg-green-50 border border-green-200 rounded-2xl p-4 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-green-900">
              <p className="font-bold text-sm">Retorno do pagamento recebido</p>
              <p className="mt-0.5 leading-relaxed">
                Assim que a operadora confirmar a transação, o status abaixo muda automaticamente para{" "}
                <strong>Concluído</strong>.
              </p>
            </div>
          </div>
        )}
        {returnBanner === "pendente" && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900">
              <p className="font-bold text-sm">Pagamento em processamento</p>
              <p className="mt-0.5 leading-relaxed">
                Seu pedido ainda aguarda confirmação do pagamento. Você pode acompanhar o status aqui a qualquer momento.
              </p>
            </div>
          </div>
        )}
        {returnBanner === "falha" && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 flex items-start gap-3">
            <XCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-red-900">
              <p className="font-bold text-sm">Pagamento não concluído</p>
              <p className="mt-0.5 leading-relaxed">
                Você pode tentar pagar novamente ou copiar a chave PIX abaixo quando disponível.
              </p>
            </div>
          </div>
        )}

        {/* Resumo */}
        <div className="grid grid-cols-2 gap-3">
          <div
            className={`rounded-2xl p-4 border shadow-sm ${
              pendingSubs.length > 0
                ? "bg-amber-50 border-amber-200"
                : "bg-white border-gray-100"
            }`}
          >
            <div className="flex items-center gap-2 mb-1">
              <Clock
                className={`w-4 h-4 ${
                  pendingSubs.length > 0 ? "text-amber-600" : "text-gray-400"
                }`}
              />
              <span className="text-xs font-bold text-gray-700">
                Aguardando pagamento
              </span>
            </div>
            <p className="text-2xl font-black text-gray-900">{pendingSubs.length}</p>
            <p className="text-xs text-gray-600 mt-0.5">
              {pendingSubs.length > 0
                ? `Total: R$ ${pendingTotal.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
                : "Nenhuma pendência"}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="w-4 h-4 text-green-600" />
              <span className="text-xs font-bold text-gray-700">
                Concluídos / Ativos
              </span>
            </div>
            <p className="text-2xl font-black text-gray-900">{completedSubs.length}</p>
            <p className="text-xs text-gray-600 mt-0.5">
              {completedSubs.length > 0 ? "Benefícios liberados" : "Nenhum ativo ainda"}
            </p>
          </div>
        </div>

        {/* Destaque: Pagamentos aguardando pagamento (com cópia de PIX direta!) */}
        {!loading && pendingSubs.length > 0 && (
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-600" />
                Aguardando pagamento ({pendingSubs.length})
              </h2>
            </div>

            {pendingSubs.map((s) => (
              <div
                key={s.id}
                className="bg-white border-2 border-amber-300 rounded-2xl p-4 shadow-sm flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-black text-gray-900 text-base">
                      {getPlanDisplayName(s.plano)}
                    </p>
                    {s.adId && adTitles[s.adId] && (
                      <Link
                        href={`/anuncio/${s.adId}`}
                        className="text-xs text-purple-700 font-semibold hover:underline inline-flex items-center gap-1 mt-0.5"
                      >
                        Anúncio: {adTitles[s.adId]}
                        <ExternalLink className="w-3 h-3" />
                      </Link>
                    )}
                    <p className="text-xs text-gray-500 mt-1">
                      Solicitado em {formatDateTime(s.createdAt)} ({timeAgo(s.createdAt)})
                    </p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <Badge variant="yellow">⏳ Aguardando</Badge>
                    <p className="text-base font-black text-gray-900 mt-1">
                      R$ {s.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                </div>

                {/* Bloco PIX sempre acessível para copiar novamente */}
                <PixCopyBox
                  pixKey={gatewayStatus?.pixKey}
                  pixReceiver={gatewayStatus?.pixReceiver}
                  valor={s.valor}
                  referenceId={s.id}
                  copyLabel="Copiar chave PIX novamente"
                />

                <div className="flex flex-col sm:flex-row gap-2">
                  {gatewayStatus?.gatewayActive && (
                    <Button
                      size="sm"
                      className="flex-1"
                      loading={retryingId === s.id}
                      onClick={() => handleRetryOnline(s)}
                    >
                      Pagar online agora ({gatewayStatus.providerLabel})
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCancelTarget(s)}
                    className="sm:w-auto text-red-600 border-red-200 hover:bg-red-50"
                  >
                    Cancelar pedido
                  </Button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Se não houver pendência mas existir chave PIX, ainda permite copiar facilmente */}
        {!loading && pendingSubs.length === 0 && gatewayStatus?.pixKey && (
          <PixCopyBox
            pixKey={gatewayStatus.pixKey}
            pixReceiver={gatewayStatus.pixReceiver}
            copyLabel="Copiar chave PIX"
            compact
          />
        )}

        {/* Histórico completo com filtros */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-black text-gray-900">
              Histórico de pagamentos
            </h2>
            <span className="text-xs text-gray-500">
              {subs.length} {subs.length === 1 ? "registro" : "registros"}
            </span>
          </div>

          {/* Abas de filtro */}
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: "todos", label: `Todos (${subs.length})` },
                { id: "pendente", label: `Aguardando (${pendingSubs.length})` },
                { id: "concluido", label: `Concluídos (${completedSubs.length})` },
                { id: "outros", label: `Outros (${otherSubs.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors ${
                  filter === tab.id
                    ? "bg-purple-700 text-white"
                    : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="flex flex-col gap-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="bg-white rounded-2xl p-4 animate-pulse">
                  <div className="h-4 bg-gray-200 rounded w-1/2 mb-2" />
                  <div className="h-3 bg-gray-200 rounded w-1/3" />
                </div>
              ))}
            </div>
          ) : filteredSubs.length === 0 ? (
            <div className="bg-white rounded-2xl p-8 text-center border border-gray-100 shadow-sm">
              <div className="text-4xl mb-2">💳</div>
              <p className="font-bold text-gray-900">
                {subs.length === 0
                  ? "Você ainda não tem pagamentos"
                  : "Nenhum pagamento nesta categoria"}
              </p>
              <p className="text-xs text-gray-500 mt-1 mb-4">
                Ao contratar um plano ou impulsionar um anúncio, você acompanha aqui se o pagamento foi concluído ou aguarda confirmação.
              </p>
              <div className="flex flex-col sm:flex-row gap-2 justify-center">
                <Link href="/planos">
                  <Button size="sm" icon={<Sparkles className="w-4 h-4" />}>
                    Ver planos
                  </Button>
                </Link>
                <Link href="/impulsionar">
                  <Button variant="outline" size="sm" icon={<Zap className="w-4 h-4" />}>
                    Impulsionar anúncio
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {filteredSubs.map((s) => {
                const isPaidActive = s.status === "ativo" && s.valor > 0;
                const isFreeActive = s.status === "ativo" && s.valor === 0;
                const isPending = s.status === "pendente";
                const isExpired = s.status === "expirado";
                const isCancelled = s.status === "cancelado";

                return (
                  <div
                    key={s.id}
                    className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm flex flex-col gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-bold text-gray-900 text-sm sm:text-base">
                          {getPlanDisplayName(s.plano)}
                        </p>
                        {s.adId && adTitles[s.adId] && (
                          <p className="text-xs text-purple-700 font-medium truncate mt-0.5">
                            Anúncio: {adTitles[s.adId]}
                          </p>
                        )}
                        <p className="text-xs text-gray-500 mt-0.5">
                          {formatDateTime(s.createdAt)} · Ref #{s.id.slice(0, 8)}
                        </p>
                      </div>

                      <div className="text-right flex-shrink-0">
                        {isPaidActive && (
                          <Badge variant="green">✅ Pagamento concluído</Badge>
                        )}
                        {isFreeActive && (
                          <Badge variant="green">🌱 Plano grátis ativo</Badge>
                        )}
                        {isPending && (
                          <Badge variant="yellow">⏳ Aguardando pagamento</Badge>
                        )}
                        {isExpired && (
                          <Badge variant="gray">⌛ Concluído (expirado)</Badge>
                        )}
                        {isCancelled && (
                          <Badge variant="red">✕ Cancelado</Badge>
                        )}
                        <p className="text-sm font-black text-gray-900 mt-1">
                          {s.valor === 0
                            ? "Grátis"
                            : `R$ ${s.valor.toLocaleString("pt-BR", {
                                minimumFractionDigits: 2,
                              })}`}
                        </p>
                      </div>
                    </div>

                    {/* Detalhe de validade ou ação */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-50 text-xs">
                      <span className="text-gray-600">
                        {isPaidActive && s.expiresAt
                          ? `Benefício ativo até ${new Date(s.expiresAt).toLocaleDateString("pt-BR")}`
                          : isPaidActive
                          ? "Pagamento confirmado e benefício liberado"
                          : isFreeActive
                          ? "Plano gratuito ativo"
                          : isPending
                          ? "Aguardando confirmação do pagamento ou liberação do Admin"
                          : isExpired && s.expiresAt
                          ? `Expirou em ${new Date(s.expiresAt).toLocaleDateString("pt-BR")}`
                          : "Solicitação cancelada"}
                      </span>

                      {isPending && (
                        <div className="flex items-center gap-2">
                          {gatewayStatus?.pixKey ? (
                            <button
                              type="button"
                              onClick={() => handleQuickCopyPix(s.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors cursor-pointer"
                            >
                              {copiedId === s.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  PIX copiado!
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copiar chave PIX
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPixId((cur) => (cur === s.id ? null : s.id))
                              }
                              className="text-amber-700 font-bold hover:underline"
                            >
                              Ver detalhes
                            </button>
                          )}
                        </div>
                      )}

                      {(isExpired || isCancelled) && (
                        <Link
                          href={
                            ["topo_feed", "destaque", "verificado"].includes(s.plano)
                              ? "/impulsionar"
                              : "/planos"
                          }
                          className="text-purple-700 font-bold hover:underline"
                        >
                          Contratar novamente →
                        </Link>
                      )}
                    </div>

                    {isPending && expandedPixId === s.id && (
                      <div className="pt-1">
                        <PixCopyBox
                          pixKey={gatewayStatus?.pixKey}
                          pixReceiver={gatewayStatus?.pixReceiver}
                          valor={s.valor}
                          referenceId={s.id}
                          copyLabel="Copiar chave PIX novamente"
                          compact
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Info método atual + atalhos */}
        <div className="bg-white border border-gray-200 rounded-2xl p-4 flex flex-col gap-3">
          <div className="flex items-start gap-2.5">
            <CreditCard className="w-4 h-4 text-purple-700 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-gray-600 leading-relaxed">
              <p className="font-bold text-gray-800">
                Método configurado: {gatewayStatus?.providerLabel ?? "PIX / Liberação pelo Admin"}
              </p>
              <p className="mt-0.5">
                {gatewayStatus?.gatewayActive
                  ? gatewayStatus.message
                  : "Após realizar o PIX, o status muda para Concluído assim que o Administrador confirmar o recebimento."}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Link href="/planos">
              <Button variant="outline" size="sm" fullWidth>
                ⭐ Ver Planos
              </Button>
            </Link>
            <Link href="/impulsionar">
              <Button variant="outline" size="sm" fullWidth>
                🚀 Impulsionar
              </Button>
            </Link>
          </div>
        </div>
      </div>

      {/* Modal confirmar cancelamento */}
      <Modal
        isOpen={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title="Cancelar solicitação?"
        size="sm"
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-gray-700">
            Deseja cancelar o pedido{" "}
            <strong>{cancelTarget ? getPlanDisplayName(cancelTarget.plano) : ""}</strong>{" "}
            (R${" "}
            {cancelTarget?.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
            )? Se você já fez o PIX, não cancele — aguarde a confirmação.
          </p>
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => setCancelTarget(null)}
              className="flex-1"
            >
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={cancelling}
              onClick={handleConfirmCancel}
              className="flex-1"
            >
              Cancelar pedido
            </Button>
          </div>
        </div>
      </Modal>
    </AppLayout>
  );
}
