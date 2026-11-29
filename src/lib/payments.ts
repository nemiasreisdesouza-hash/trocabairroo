// ═══════════════════════════════════════════════════════════
// PAYMENTS · Verificação e integração de método de pagamento
// Regras de segurança:
// 1. Nenhuma função paga é ativada sem pagamento confirmado
//    (webhook verificado) OU liberação explícita do Admin.
// 2. Preços e durações sempre derivados do catálogo server-side.
// ═══════════════════════════════════════════════════════════

import { PLANOS_ASSINATURA, IMPULSIONAMENTOS } from "./constants";

export type PaymentProvider = "mercadopago" | "stripe" | "none";

export type PaymentGatewayStatus = {
  gatewayActive: boolean;
  provider: PaymentProvider;
  providerLabel: string;
  manualPixConfigured: boolean;
  pixKey: string | null;
  pixReceiver: string | null;
  approvalMode: "automatic_gateway" | "manual_admin";
  message: string;
};

export type PaidPlanCatalogItem = {
  id: string;
  nome: string;
  valor: number;
  duracaoDias: number;
  tipo: "assinatura" | "impulsionamento";
};

export function getPlanCatalogItem(plano: string): PaidPlanCatalogItem | null {
  const sub = PLANOS_ASSINATURA.find((p) => p.id === plano);
  if (sub) {
    return {
      id: sub.id,
      nome: `Plano ${sub.nome}`,
      valor: sub.preco,
      duracaoDias: 30,
      tipo: "assinatura",
    };
  }
  const imp = IMPULSIONAMENTOS.find((i) => i.id === plano);
  if (imp) {
    return {
      id: imp.id,
      nome: imp.nome,
      valor: imp.valor,
      duracaoDias: imp.duracaoDias,
      tipo: "impulsionamento",
    };
  }
  return null;
}

export function getPlanDisplayName(plano: string): string {
  switch (plano) {
    case "experimente":
      return "🌱 Plano Experimente";
    case "conexao":
      return "🚀 Plano Conexão";
    case "expansao":
      return "👑 Plano Expansão";
    case "topo_feed":
      return "🚀 Topo do Feed";
    case "destaque":
      return "⭐ Selo Destaque";
    case "verificado":
      return "✅ Profissional Verificado";
    default:
      return plano;
  }
}

/**
 * Lê no servidor se há um gateway de pagamento real ativo e configurado.
 * Nunca expõe chaves secretas.
 */
export function getPaymentGatewayStatus(overrides?: {
  pixKey?: string | null;
  pixReceiver?: string | null;
}): PaymentGatewayStatus {
  const mpToken = (process.env.MERCADOPAGO_ACCESS_TOKEN || "").trim();
  const stripeKey = (process.env.STRIPE_SECRET_KEY || "").trim();
  const pixKey = (
    overrides?.pixKey ||
    process.env.PIX_KEY ||
    process.env.NEXT_PUBLIC_PIX_KEY ||
    ""
  ).trim();
  const pixReceiver = (
    overrides?.pixReceiver ||
    process.env.PIX_RECEIVER_NAME ||
    process.env.NEXT_PUBLIC_PIX_RECEIVER ||
    "TrocaES"
  ).trim();

  const hasMp = mpToken.length > 20 && !mpToken.includes("your-");
  const hasStripe = stripeKey.length > 20 && !stripeKey.includes("your-");

  if (hasMp) {
    return {
      gatewayActive: true,
      provider: "mercadopago",
      providerLabel: "Mercado Pago (PIX / Cartão)",
      manualPixConfigured: !!pixKey,
      pixKey: pixKey || null,
      pixReceiver: pixReceiver || null,
      approvalMode: "automatic_gateway",
      message: "Gateway Mercado Pago ativo. Benefícios liberados automaticamente após confirmação do pagamento.",
    };
  }

  if (hasStripe) {
    return {
      gatewayActive: true,
      provider: "stripe",
      providerLabel: "Stripe (Cartão)",
      manualPixConfigured: !!pixKey,
      pixKey: pixKey || null,
      pixReceiver: pixReceiver || null,
      approvalMode: "automatic_gateway",
      message: "Gateway Stripe ativo. Benefícios liberados automaticamente após confirmação do pagamento.",
    };
  }

  return {
    gatewayActive: false,
    provider: "none",
    providerLabel: pixKey ? "PIX Manual + Liberação pelo Admin" : "Liberação Manual pelo Admin",
    manualPixConfigured: !!pixKey,
    pixKey: pixKey || null,
    pixReceiver: pixReceiver || null,
    approvalMode: "manual_admin",
    message:
      "Nenhum gateway de pagamento automático está ativo no momento. Solicitações pagas ficam PENDENTES e só são ativadas mediante confirmação de pagamento ou liberação pelo Administrador.",
  };
}
