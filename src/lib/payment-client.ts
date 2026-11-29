"use client";

import * as backend from "./backend";
import { getSupabase, isSupabaseConfigured } from "./supabase";
import type { PaymentGatewayStatus } from "./payments";

export async function fetchPaymentGatewayStatus(): Promise<PaymentGatewayStatus> {
  let status: PaymentGatewayStatus = {
    gatewayActive: false,
    provider: "none",
    providerLabel: "Liberação Manual pelo Admin",
    manualPixConfigured: false,
    pixKey: null,
    pixReceiver: null,
    approvalMode: "manual_admin",
    message:
      "Nenhum gateway de pagamento automático está ativo. Solicitações pagas ficam pendentes até confirmação do pagamento ou liberação pelo Administrador.",
  };

  try {
    const res = await fetch("/api/payments/status", { cache: "no-store" });
    if (res.ok) {
      status = (await res.json()) as PaymentGatewayStatus;
    }
  } catch {}

  // Em modo demo (localStorage), também lê chave PIX salva pelo Admin em site_content
  if (!isSupabaseConfigured()) {
    try {
      const content = await backend.getSiteContent();
      const demoPixKey = (content["payment.pix_key"] || "").trim();
      const demoPixReceiver = (content["payment.pix_receiver"] || "").trim();
      if (demoPixKey) {
        status = {
          ...status,
          manualPixConfigured: true,
          pixKey: demoPixKey,
          pixReceiver: demoPixReceiver || status.pixReceiver || "TrocaES",
          providerLabel: status.gatewayActive
            ? status.providerLabel
            : "PIX Manual + Liberação pelo Admin",
        };
      }
    } catch {}
  }

  return status;
}

export type PaidPurchaseOutcome =
  | { kind: "redirected"; checkoutUrl: string }
  | { kind: "activated" }
  | { kind: "pending"; subscriptionId: string };

/**
 * Executa solicitação de plano/impulsionamento pago de forma segura:
 * - Se gateway real estiver ativo em produção (Mercado Pago / Stripe), cria sessão no servidor e redireciona.
 * - Caso contrário, registra solicitação PENDENTE (nunca ativa sem pagamento/admin!).
 */
export async function requestPaidFeature(
  userId: string,
  plano: string,
  adId?: string | null,
  existingSubscriptionId?: string | null
): Promise<PaidPurchaseOutcome> {
  const status = await fetchPaymentGatewayStatus();

  if (status.gatewayActive && isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data: sessionData } = (await sb?.auth.getSession()) ?? { data: { session: null } };
    const token = sessionData.session?.access_token;
    if (!token) throw new Error("Sessão expirada. Faça login novamente.");

    const res = await fetch("/api/payments/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        plano,
        adId: adId ?? null,
        subscriptionId: existingSubscriptionId ?? null,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.checkoutUrl) {
      throw new Error(data?.error || "Não foi possível iniciar o pagamento.");
    }
    window.location.href = data.checkoutUrl;
    return { kind: "redirected", checkoutUrl: data.checkoutUrl };
  }

  const res = await backend.activatePlan(userId, plano, adId ?? null);
  if (res.activated) {
    return { kind: "activated" };
  }
  return { kind: "pending", subscriptionId: res.subscriptionId };
}
