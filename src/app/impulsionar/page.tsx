"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Zap, Star, Shield, Crown, CreditCard } from "lucide-react";
import Button from "@/components/ui/Button";
import Modal from "@/components/ui/Modal";
import PixCopyBox from "@/components/payments/PixCopyBox";
import { useAuth } from "@/contexts/AuthContext";
import { IMPULSIONAMENTOS, type Impulsionamento } from "@/lib/constants";
import * as backend from "@/lib/backend";
import { fetchPaymentGatewayStatus, requestPaidFeature } from "@/lib/payment-client";
import type { PaymentGatewayStatus } from "@/lib/payments";
import toast from "react-hot-toast";

type MyAd = {
  id: string;
  titulo: string;
  tipo: string;
  categoria: string;
};

const planIcons = {
  topo_feed: <Zap className="w-6 h-6" />,
  destaque: <Star className="w-6 h-6" />,
  verificado: <Shield className="w-6 h-6" />,
};

const planColors = {
  topo_feed: "from-purple-500 to-purple-700",
  destaque: "from-yellow-400 to-yellow-600",
  verificado: "from-blue-500 to-blue-700",
};

export default function ImpulsionarPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [myAds, setMyAds] = useState<MyAd[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<Impulsionamento | null>(null);
  const [selectedAd, setSelectedAd] = useState<string>("");
  const [confirmModal, setConfirmModal] = useState(false);
  const [pendingBoost, setPendingBoost] = useState<{ plan: Impulsionamento; subscriptionId: string } | null>(null);
  const [gatewayStatus, setGatewayStatus] = useState<PaymentGatewayStatus | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchPaymentGatewayStatus().then(setGatewayStatus).catch(() => {});
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    backend
      .listUserAds(user.id)
      .then((ads) => setMyAds(ads.filter((a) => a.status === "ativo")))
      .catch(() => {});
  }, [user, authLoading, router]);

  const handleSelectPlan = (plano: Impulsionamento) => {
    setSelectedPlan(plano);
    if (plano.id !== "verificado" && myAds.length > 0) {
      setSelectedAd(myAds[0].id);
    }
  };

  const handleConfirm = async () => {
    if (!user || !selectedPlan) return;
    if (selectedPlan.id !== "verificado" && !selectedAd) {
      toast.error("Selecione um anúncio");
      return;
    }

    setLoading(true);
    try {
      const outcome = await requestPaidFeature(user.id, selectedPlan.id, selectedAd || null);
      if (outcome.kind === "redirected") return;

      setConfirmModal(false);
      if (outcome.kind === "activated") {
        toast.success("Impulsionamento ativado com sucesso! 🚀");
        router.push("/dashboard");
      } else {
        setPendingBoost({ plan: selectedPlan, subscriptionId: outcome.subscriptionId });
        toast.success(
          "Solicitação registrada! Copie a chave PIX ou acompanhe em Meus Pagamentos."
        );
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Erro ao processar";
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF9FB] pb-8">
      <div className="bg-white border-b border-gray-100 px-4 py-4 flex items-center gap-3 sticky top-0 z-10">
        <button
          onClick={() => router.back()}
          className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-gray-100"
        >
          <ArrowLeft className="w-5 h-5 text-gray-700" />
        </button>
        <div>
          <h1 className="font-black text-gray-900 text-lg">Impulsionar</h1>
          <p className="text-xs text-gray-500">Apareça para mais pessoas</p>
        </div>
      </div>

      <div className="max-w-lg mx-auto px-4 py-6 flex flex-col gap-4">
        <p className="text-gray-600 text-sm">
          Escolha um impulsionamento para dar mais visibilidade ao seu anúncio
          ou perfil.
        </p>

        {IMPULSIONAMENTOS.map((plano) => {
          const isSelected = selectedPlan?.id === plano.id;
          const key = plano.id as keyof typeof planColors;

          return (
            <button
              key={plano.id}
              onClick={() => handleSelectPlan(plano)}
              className={`w-full rounded-2xl overflow-hidden text-left transition-all ${
                isSelected ? "ring-2 ring-purple-600 shadow-lg" : "shadow-sm"
              }`}
            >
              <div
                className={`bg-gradient-to-r ${planColors[key]} p-4 flex items-center gap-3 text-white`}
              >
                <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center">
                  {planIcons[key]}
                </div>
                <div>
                  <p className="font-black text-lg">
                    {plano.badge} {plano.nome}
                  </p>
                  <p className="text-white/80 text-sm">{plano.descricao}</p>
                </div>
                {isSelected && (
                  <CheckCircle2 className="w-6 h-6 ml-auto flex-shrink-0" />
                )}
              </div>
              <div className="bg-white p-4">
                <div className="flex items-end gap-1">
                  <span className="text-3xl font-black text-gray-900">
                    R${" "}
                    {plano.valor.toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                  {plano.id === "verificado" && (
                    <span className="text-gray-500 text-sm mb-1">/mês</span>
                  )}
                </div>
                <p className="text-gray-500 text-sm mt-1">
                  {plano.id === "verificado"
                    ? "Verificação por 30 dias"
                    : `Válido por ${plano.duracaoDias} dias`}
                </p>
              </div>
            </button>
          );
        })}

        {/* Planos mensais */}
        <Link
          href="/planos"
          className="bg-gradient-to-br from-purple-700 to-purple-900 rounded-2xl p-4 text-white flex items-center gap-3"
        >
          <div className="w-10 h-10 bg-white/15 rounded-xl flex items-center justify-center flex-shrink-0">
            <Crown className="w-5 h-5 text-yellow-400" />
          </div>
          <div className="flex-1">
            <p className="font-black">Planos mensais</p>
            <p className="text-purple-200 text-xs">
              Conexão R$ 49,90/mês · Expansão R$ 89,90/mês
            </p>
          </div>
        </Link>

        {selectedPlan && selectedPlan.id !== "verificado" && myAds.length > 0 && (
          <div className="bg-white rounded-2xl p-4 shadow-sm">
            <p className="text-sm font-bold text-gray-700 mb-2">
              Selecione o anúncio
            </p>
            <div className="flex flex-col gap-2">
              {myAds.map((ad) => (
                <button
                  key={ad.id}
                  onClick={() => setSelectedAd(ad.id)}
                  className={`w-full text-left p-3 rounded-xl border-2 transition-all ${
                    selectedAd === ad.id
                      ? "border-purple-600 bg-purple-50"
                      : "border-gray-200"
                  }`}
                >
                  <p className="font-semibold text-gray-900 text-sm">
                    {ad.titulo}
                  </p>
                  <p className="text-xs text-gray-500">
                    {ad.tipo} · {ad.categoria}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedPlan && selectedPlan.id !== "verificado" && myAds.length === 0 && (
          <div className="text-center py-4 bg-yellow-50 rounded-2xl border border-yellow-200">
            <p className="text-sm text-yellow-800 font-medium">
              Você precisa de um anúncio ativo para este impulsionamento
            </p>
            <Link href="/anuncio/criar" className="text-xs text-purple-700 font-semibold underline mt-1 inline-block">
              Criar anúncio agora
            </Link>
          </div>
        )}

        <div className="text-center py-4 px-4 bg-yellow-50 rounded-2xl border border-yellow-200 flex flex-col items-center gap-1.5">
          <p className="text-sm text-yellow-900 font-semibold">
            {gatewayStatus?.gatewayActive
              ? `💳 Pagamento ativo (${gatewayStatus.providerLabel})`
              : "🔒 Pagamento automático não está ativo"}
          </p>
          <p className="text-xs text-yellow-800">
            {gatewayStatus?.gatewayActive
              ? "O impulsionamento é ativado automaticamente após confirmação do pagamento."
              : "Ao solicitar, o pedido fica aguardando pagamento e é ativado após confirmação ou liberação pelo Administrador."}
          </p>
          <Link
            href="/pagamentos"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-purple-700 hover:text-purple-900 mt-1"
          >
            <CreditCard className="w-3.5 h-3.5" />
            Ver status de pagamentos / copiar PIX →
          </Link>
        </div>

        <Button
          onClick={() => selectedPlan && setConfirmModal(true)}
          disabled={!selectedPlan}
          fullWidth
          size="lg"
          variant="secondary"
        >
          {selectedPlan
            ? `${gatewayStatus?.gatewayActive ? "Pagar" : "Solicitar"} ${selectedPlan.nome} · R$ ${selectedPlan.valor.toFixed(2)}`
            : "Selecione um plano acima"}
        </Button>
      </div>

      <Modal
        isOpen={confirmModal}
        onClose={() => setConfirmModal(false)}
        title="Confirmar solicitação"
        size="sm"
      >
        <div className="flex flex-col gap-4">
          <p className="text-gray-700">
            Solicitar <strong>{selectedPlan?.nome}</strong> por{" "}
            <strong>R$ {selectedPlan?.valor.toFixed(2)}</strong>?
          </p>
          {!gatewayStatus?.gatewayActive && (
            <>
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
                ⏳ Como o pagamento online automático não está ativo, o benefício só será ativado após confirmação do pagamento ou liberação pelo Admin.
              </p>
              {gatewayStatus?.pixKey && (
                <PixCopyBox
                  pixKey={gatewayStatus.pixKey}
                  pixReceiver={gatewayStatus.pixReceiver}
                  valor={selectedPlan?.valor}
                  compact
                />
              )}
            </>
          )}
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => setConfirmModal(false)}
              className="flex-1"
            >
              Cancelar
            </Button>
            <Button onClick={handleConfirm} loading={loading} className="flex-1">
              Confirmar
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={!!pendingBoost}
        onClose={() => setPendingBoost(null)}
        title="Aguardando pagamento ⏳"
        size="sm"
      >
        <div className="flex flex-col gap-4">
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-sm text-amber-900 leading-relaxed">
            Sua solicitação para <strong>{pendingBoost?.plan.nome}</strong> (R${" "}
            {pendingBoost?.plan.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
            ) foi registrada e está <strong>aguardando pagamento</strong>.
            <br />
            <br />
            Se precisar copiar a chave PIX novamente depois, acesse <strong>Meus Pagamentos</strong>.
          </div>
          <PixCopyBox
            pixKey={gatewayStatus?.pixKey}
            pixReceiver={gatewayStatus?.pixReceiver}
            valor={pendingBoost?.plan.valor}
            referenceId={pendingBoost?.subscriptionId}
            copyLabel="Copiar chave PIX"
          />
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => {
                setPendingBoost(null);
                router.push("/pagamentos");
              }}
              fullWidth
            >
              Ir para Meus Pagamentos 💳
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setPendingBoost(null);
                router.push("/dashboard");
              }}
              fullWidth
            >
              Ir para o Painel
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
