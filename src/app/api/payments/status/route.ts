import { NextResponse } from "next/server";
import { getPaymentGatewayStatus } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function GET() {
  const status = getPaymentGatewayStatus();
  return NextResponse.json(status, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
