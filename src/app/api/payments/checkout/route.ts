import { NextRequest, NextResponse } from "next/server";
import { getSupabase, getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { getPaymentGatewayStatus, getPlanCatalogItem } from "@/lib/payments";
import { isValidUUID } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
    }

    const plano = typeof body.plano === "string" ? body.plano.trim() : "";
    const adId = typeof body.adId === "string" && body.adId.trim() ? body.adId.trim() : null;
    const existingSubId =
      typeof body.subscriptionId === "string" && body.subscriptionId.trim()
        ? body.subscriptionId.trim()
        : null;

    const item = getPlanCatalogItem(plano);
    if (!item || item.valor <= 0) {
      return NextResponse.json(
        { error: "Plano ou impulsionamento pago inválido" },
        { status: 400 }
      );
    }

    if (adId && !isValidUUID(adId)) {
      return NextResponse.json({ error: "ID de anúncio inválido" }, { status: 400 });
    }
    if (existingSubId && !isValidUUID(existingSubId)) {
      return NextResponse.json({ error: "ID de pagamento inválido" }, { status: 400 });
    }

    const gateway = getPaymentGatewayStatus();
    if (!gateway.gatewayActive) {
      return NextResponse.json(
        {
          gatewayActive: false,
          provider: "none",
          message: gateway.message,
        },
        { status: 400 }
      );
    }

    if (!isSupabaseConfigured()) {
      return NextResponse.json(
        { error: "Checkout online requer Supabase configurado." },
        { status: 400 }
      );
    }

    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    }

    const sb = getSupabase();
    const sbAdmin = getSupabaseAdmin();
    if (!sb || !sbAdmin) {
      return NextResponse.json(
        { error: "Servidor sem SUPABASE_SERVICE_ROLE_KEY configurada para checkout seguro." },
        { status: 500 }
      );
    }

    const { data: userRes, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !userRes?.user) {
      return NextResponse.json({ error: "Sessão inválida" }, { status: 401 });
    }
    const userId = userRes.user.id;

    // Verifica propriedade do anúncio se adId foi enviado
    if (adId) {
      const { data: adRow } = await sbAdmin
        .from("ads")
        .select("id, user_id")
        .eq("id", adId)
        .maybeSingle();
      if (!adRow || adRow.user_id !== userId) {
        return NextResponse.json({ error: "Anúncio não pertence a você" }, { status: 403 });
      }
    }

    let subId: string | null = null;
    if (existingSubId) {
      const { data: existingSub } = await sbAdmin
        .from("subscriptions")
        .select("id, user_id, status")
        .eq("id", existingSubId)
        .maybeSingle();
      if (existingSub && existingSub.user_id === userId && existingSub.status === "pendente") {
        subId = existingSub.id;
      }
    }

    if (!subId) {
      // Cria assinatura PENDENTE (só o webhook ou Admin ativa!)
      const { data: sub, error: subErr } = await sbAdmin
        .from("subscriptions")
        .insert({
          user_id: userId,
          plano: item.id,
          ad_id: adId,
          valor: item.valor,
          status: "pendente",
          expires_at: null,
        })
        .select("id")
        .single();

      if (subErr || !sub) {
        return NextResponse.json(
          { error: subErr?.message || "Erro ao criar solicitação de pagamento" },
          { status: 500 }
        );
      }
      subId = String(sub.id);
    }
    const resolvedSubId = subId;

    const origin = req.nextUrl.origin;

    if (gateway.provider === "mercadopago") {
      const mpToken = process.env.MERCADOPAGO_ACCESS_TOKEN!.trim();
      const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${mpToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          items: [
            {
              id: item.id,
              title: `TrocaES · ${item.nome}`,
              quantity: 1,
              unit_price: item.valor,
              currency_id: "BRL",
            },
          ],
          external_reference: resolvedSubId,
          notification_url: `${origin}/api/payments/webhook?provider=mercadopago`,
          back_urls: {
            success: `${origin}/pagamentos?pagamento=sucesso`,
            pending: `${origin}/pagamentos?pagamento=pendente`,
            failure: `${origin}/pagamentos?pagamento=falha`,
          },
          auto_return: "approved",
        }),
      });

      const mpData = await mpRes.json().catch(() => null);
      if (!mpRes.ok || !mpData?.init_point) {
        return NextResponse.json(
          { error: "Erro ao criar checkout no Mercado Pago" },
          { status: 502 }
        );
      }

      return NextResponse.json({
        gatewayActive: true,
        provider: "mercadopago",
        subscriptionId: resolvedSubId,
        checkoutUrl: mpData.init_point,
      });
    }

    if (gateway.provider === "stripe") {
      const stripeKey = process.env.STRIPE_SECRET_KEY!.trim();
      const params = new URLSearchParams();
      params.append("mode", "payment");
      params.append("success_url", `${origin}/pagamentos?pagamento=sucesso`);
      params.append("cancel_url", `${origin}/pagamentos?pagamento=cancelado`);
      params.append("line_items[0][price_data][currency]", "brl");
      params.append("line_items[0][price_data][unit_amount]", String(Math.round(item.valor * 100)));
      params.append("line_items[0][price_data][product_data][name]", `TrocaES · ${item.nome}`);
      params.append("line_items[0][quantity]", "1");
      params.append("client_reference_id", resolvedSubId);
      params.append("metadata[subscription_id]", resolvedSubId);

      const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      });

      const stripeData = await stripeRes.json().catch(() => null);
      if (!stripeRes.ok || !stripeData?.url) {
        return NextResponse.json(
          { error: "Erro ao criar checkout no Stripe" },
          { status: 502 }
        );
      }

      return NextResponse.json({
        gatewayActive: true,
        provider: "stripe",
        subscriptionId: resolvedSubId,
        checkoutUrl: stripeData.url,
      });
    }

    return NextResponse.json({ error: "Provedor não suportado" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erro interno" },
      { status: 500 }
    );
  }
}
