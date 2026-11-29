import { NextResponse } from "next/server";
import { getPaymentGatewayStatus } from "@/lib/payments";
import { getSupabase, getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET() {
  let overrides: { pixKey?: string | null; pixReceiver?: string | null } | undefined;

  if (isSupabaseConfigured()) {
    try {
      const sb = getSupabaseAdmin() ?? getSupabase();
      if (sb) {
        const { data } = await sb
          .from("site_content")
          .select("key, value")
          .in("key", ["payment.pix_key", "payment.pix_receiver"]);
        if (data && data.length > 0) {
          const map = Object.fromEntries(data.map((r: { key: string; value: string }) => [r.key, r.value]));
          overrides = {
            pixKey: map["payment.pix_key"] || null,
            pixReceiver: map["payment.pix_receiver"] || null,
          };
        }
      }
    } catch {
      // Fallback silencioso para variáveis de ambiente
    }
  }

  const status = getPaymentGatewayStatus(overrides);
  return NextResponse.json(status, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
