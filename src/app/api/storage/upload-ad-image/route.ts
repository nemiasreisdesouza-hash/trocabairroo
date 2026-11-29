import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabase, getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { isValidUUID } from "@/lib/security";

export const dynamic = "force-dynamic";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasValidImageMagic(buf: Uint8Array, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === "image/jpeg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === "image/png") {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    );
  }
  if (mime === "image/webp") {
    return (
      buf[0] === 0x52 &&
      buf[1] === 0x49 &&
      buf[2] === 0x46 &&
      buf[3] === 0x46 &&
      buf[8] === 0x57 &&
      buf[9] === 0x45 &&
      buf[10] === 0x42 &&
      buf[11] === 0x50
    );
  }
  return false;
}

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseConfigured()) {
      return NextResponse.json(
        { error: "Supabase não configurado" },
        { status: 400 }
      );
    }

    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (!token) {
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    }

    const sb = getSupabase();
    if (!sb) {
      return NextResponse.json({ error: "Cliente Supabase indisponível" }, { status: 500 });
    }

    const { data: userRes, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !userRes?.user) {
      return NextResponse.json({ error: "Sessão expirada. Faça login novamente." }, { status: 401 });
    }
    const userId = userRes.user.id;

    const form = await req.formData();
    const adId = String(form.get("adId") || "").trim();
    const file = form.get("file");

    if (!isValidUUID(adId)) {
      return NextResponse.json({ error: "ID de anúncio inválido" }, { status: 400 });
    }
    if (!(file instanceof Blob)) {
      return NextResponse.json({ error: "Arquivo de imagem ausente" }, { status: 400 });
    }
    if (file.size === 0 || file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "Imagem deve ter até 5MB" }, { status: 400 });
    }

    const contentType = ALLOWED_TYPES.has(file.type) ? file.type : "image/jpeg";
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    if (!hasValidImageMagic(bytes, contentType)) {
      return NextResponse.json(
        { error: "Conteúdo do arquivo não corresponde a uma imagem válida" },
        { status: 400 }
      );
    }

    const ext =
      contentType === "image/webp"
        ? ".webp"
        : contentType === "image/png"
        ? ".png"
        : ".jpg";
    const safePath = `${userId}/${adId}/${crypto.randomUUID()}${ext}`;

    // Usa service_role se configurado, senão usa o token autenticado do próprio usuário (RLS storage)
    const sbUrl = (
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_PROJECT_URL ||
      ""
    ).trim();
    const sbAnon = (
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_KEY ||
      ""
    ).trim();

    const uploadClient =
      getSupabaseAdmin() ||
      createClient(sbUrl, sbAnon, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });

    const { error: uploadErr } = await uploadClient.storage
      .from("ads")
      .upload(safePath, bytes, {
        contentType,
        upsert: false,
      });

    if (uploadErr) {
      return NextResponse.json(
        { error: "Falha no upload para o Storage: " + uploadErr.message },
        { status: 500 }
      );
    }

    const { data: pub } = uploadClient.storage.from("ads").getPublicUrl(safePath);
    return NextResponse.json({
      success: true,
      url: pub.publicUrl,
      path: safePath,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erro interno no upload" },
      { status: 500 }
    );
  }
}
