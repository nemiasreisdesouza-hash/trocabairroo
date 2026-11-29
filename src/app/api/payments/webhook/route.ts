import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getPlanCatalogItem } from "@/lib/payments";
import { isValidUUID } from "@/lib/security";

export const dynamic = "force-dynamic";

async function activatePaidSubscription(subId: string) {
  if (!isValidUUID(subId)) return { ok: false, error: "subscription_id inválido" };
  const sbAdmin = getSupabaseAdmin();
  if (!sbAdmin) return { ok: false, error: "SUPABASE_SERVICE_ROLE_KEY ausente" };

  const { data: sub, error: subErr } = await sbAdmin
    .from("subscriptions")
    .select("id, user_id, plano, ad_id, status, valor")
    .eq("id", subId)
    .maybeSingle();

  if (subErr || !sub) return { ok: false, error: "Assinatura não encontrada" };
  if (sub.status === "ativo") return { ok: true, alreadyActive: true };

  const item = getPlanCatalogItem(sub.plano);
  const dias = item?.duracaoDias ?? 30;
  const expiresAt = new Date(Date.now() + dias * 86400_000).toISOString();

  await sbAdmin
    .from("subscriptions")
    .update({ status: "ativo", expires_at: expiresAt })
    .eq("id", subId);

  if (sub.plano === "topo_feed" && sub.ad_id) {
    await sbAdmin
      .from("ads")
      .update({
        topo_feed: true,
        is_top_feed: true,
        top_feed_until: expiresAt,
        boost_type: "topo_feed",
      })
      .eq("id", sub.ad_id);
  } else if (sub.plano === "destaque" && sub.ad_id) {
    await sbAdmin
      .from("ads")
      .update({
        destaque: true,
        is_featured: true,
        featured_until: expiresAt,
        boost_type: "destaque",
      })
      .eq("id", sub.ad_id);
  } else if (sub.plano === "verificado" || sub.plano === "expansao") {
    const { data: prof } = await sbAdmin
      .from("profiles")
      .select("verified_until")
      .eq("id", sub.user_id)
      .maybeSingle();

    const currentUntil = prof?.verified_until ? new Date(prof.verified_until).getTime() : 0;
    const baseMs = Math.max(currentUntil, Date.now());
    const nextVerifiedUntil = new Date(baseMs + 30 * 86400_000).toISOString();

    await sbAdmin
      .from("profiles")
      .update({ verificado: true, verified_until: nextVerifiedUntil })
      .eq("id", sub.user_id);
  }

  return { ok: true };
}

function verifyStripeSignature(rawBody: string, sigHeader: string, secret: string): boolean {
  try {
    const parts = Object.fromEntries(
      sigHeader.split(",").map((kv) => {
        const [k, v] = kv.split("=");
        return [k?.trim(), v?.trim()];
      })
    );
    const timestamp = parts.t;
    const v1 = parts.v1;
    if (!timestamp || !v1) return false;
    const signedPayload = `${timestamp}.${rawBody}`;
    const expected = crypto.createHmac("sha256", secret).update(signedPayload).digest("hex");
    return crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const provider = req.nextUrl.searchParams.get("provider");

  // ── Stripe Webhook ──
  const stripeSig = req.headers.get("stripe-signature");
  if (provider === "stripe" || stripeSig) {
    const stripeKey = (process.env.STRIPE_SECRET_KEY || "").trim();
    const stripeSecret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
    if (!stripeKey || !stripeSecret || !stripeSig) {
      return NextResponse.json({ error: "Stripe webhook não configurado" }, { status: 400 });
    }
    if (!verifyStripeSignature(rawBody, stripeSig, stripeSecret)) {
      return NextResponse.json({ error: "Assinatura Stripe inválida" }, { status: 401 });
    }

    const event = JSON.parse(rawBody);
    if (event.type === "checkout.session.completed") {
      const sessionId = event.data?.object?.id;
      const subId =
        event.data?.object?.client_reference_id ||
        event.data?.object?.metadata?.subscription_id;
      if (sessionId && subId) {
        // Confirma diretamente na API do Stripe antes de ativar
        const verifyRes = await fetch(
          `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
          { headers: { Authorization: `Bearer ${stripeKey}` } }
        );
        const session = await verifyRes.json().catch(() => null);
        if (verifyRes.ok && session?.payment_status === "paid") {
          await activatePaidSubscription(subId);
        }
      }
    }
    return NextResponse.json({ received: true });
  }

  // ── Mercado Pago Webhook ──
  const mpToken = (process.env.MERCADOPAGO_ACCESS_TOKEN || "").trim();
  if (provider === "mercadopago" || mpToken) {
    if (!mpToken) {
      return NextResponse.json({ error: "Mercado Pago não configurado" }, { status: 400 });
    }

    const body = JSON.parse(rawBody || "{}");
    const paymentId = body?.data?.id || req.nextUrl.searchParams.get("data.id") || req.nextUrl.searchParams.get("id");
    if (!paymentId) {
      return NextResponse.json({ received: true });
    }

    // Validação opcional de x-signature quando MERCADOPAGO_WEBHOOK_SECRET estiver configurada
    const mpSecret = (process.env.MERCADOPAGO_WEBHOOK_SECRET || "").trim();
    if (mpSecret) {
      const xSig = req.headers.get("x-signature") || "";
      const xReqId = req.headers.get("x-request-id") || "";
      const sigParts = Object.fromEntries(
        xSig.split(",").map((p) => {
          const [k, v] = p.split("=");
          return [k?.trim(), v?.trim()];
        })
      );
      if (!sigParts.ts || !sigParts.v1) {
        return NextResponse.json({ error: "Assinatura Mercado Pago ausente" }, { status: 401 });
      }
      const manifest = `id:${paymentId};request-id:${xReqId};ts:${sigParts.ts};`;
      const expected = crypto.createHmac("sha256", mpSecret).update(manifest).digest("hex");
      if (sigParts.v1 !== expected) {
        return NextResponse.json({ error: "Assinatura Mercado Pago inválida" }, { status: 401 });
      }
    }

    // Consulta pagamento direto na API do Mercado Pago (nunca confia só no payload)
    const mpRes = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(paymentId))}`,
      { headers: { Authorization: `Bearer ${mpToken}` } }
    );
    const payment = await mpRes.json().catch(() => null);
    if (mpRes.ok && payment?.status === "approved" && payment?.external_reference) {
      await activatePaidSubscription(String(payment.external_reference));
    }

    return NextResponse.json({ received: true });
  }

  return NextResponse.json({ error: "Gateway não configurado" }, { status: 400 });
}
