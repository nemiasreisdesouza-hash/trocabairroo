import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { sanitizeFreeText } from "@/lib/security";
import { isValidCPF, isValidPhone } from "@/lib/validators";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseConfigured()) {
      return NextResponse.json({ ok: false, fallback: true });
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      // Sem SUPABASE_SERVICE_ROLE_KEY no ambiente → cliente usa signUp padrão
      return NextResponse.json({ ok: false, fallback: true });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    const nome = sanitizeFreeText(String(body.nome || ""), 100);
    const email = String(body.email || "").toLowerCase().trim().slice(0, 255);
    const senha = String(body.senha || "").slice(0, 128);
    const whatsapp = sanitizeFreeText(String(body.whatsapp || ""), 20);
    const cpf = String(body.cpf || "").replace(/\D/g, "").slice(0, 11);
    const uf = sanitizeFreeText(String(body.uf || "ES"), 2).toUpperCase() || "ES";
    const cidade = sanitizeFreeText(String(body.cidade || "Vitória"), 100) || "Vitória";
    const bairro = sanitizeFreeText(String(body.bairro || ""), 100);
    const rawTipo = sanitizeFreeText(String(body.tipoPerfil || "empreendedor"), 20);
    const tipoPerfil =
      rawTipo === "criador" || rawTipo === "ambos" ? rawTipo : "empreendedor";
    const categorias = Array.isArray(body.categorias)
      ? body.categorias.map((c: unknown) => sanitizeFreeText(String(c || ""), 50)).filter(Boolean).slice(0, 10)
      : [];

    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return NextResponse.json({ error: "Email inválido" }, { status: 400 });
    }
    if (nome.length < 3) {
      return NextResponse.json({ error: "Informe seu nome completo" }, { status: 400 });
    }
    if (senha.length < 8) {
      return NextResponse.json(
        { error: "Senha deve ter mínimo 8 caracteres" },
        { status: 400 }
      );
    }
    if (whatsapp && !isValidPhone(whatsapp)) {
      return NextResponse.json({ error: "WhatsApp inválido" }, { status: 400 });
    }
    if (cpf && !isValidCPF(cpf)) {
      return NextResponse.json({ error: "CPF inválido" }, { status: 400 });
    }

    const meta = {
      nome,
      whatsapp,
      cpf,
      uf,
      cidade,
      bairro,
      tipo_perfil: tipoPerfil,
      categorias,
    };

    // Cria usuário já com email_confirm: true → dispensa confirmação de e-mail no cadastro
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: true,
      user_metadata: meta,
    });

    if (createErr || !created.user) {
      const msg = (createErr?.message || "").toLowerCase();
      if (msg.includes("already") || msg.includes("exists") || msg.includes("registered")) {
        return NextResponse.json(
          { error: "Este email já está cadastrado" },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: createErr?.message || "Erro ao criar conta" },
        { status: 400 }
      );
    }

    // Garante que a linha de profile exista (trigger handle_new_auth_user já cria, mas validamos)
    const { data: existingProf } = await admin
      .from("profiles")
      .select("id")
      .eq("id", created.user.id)
      .maybeSingle();

    if (!existingProf) {
      const { error: profErr } = await admin.from("profiles").insert({
        id: created.user.id,
        nome,
        email,
        whatsapp,
        cpf,
        uf,
        cidade,
        bairro,
        tipo_perfil: tipoPerfil,
        categorias,
      });
      if (profErr) {
        await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
        return NextResponse.json(
          { error: "Erro ao criar perfil: " + profErr.message },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({ ok: true, userId: created.user.id });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erro ao criar conta" },
      { status: 500 }
    );
  }
}
