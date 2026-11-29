// ═══════════════════════════════════════════════════════════
// INTERRUPTOR INTELIGENTE · Cliente Supabase
//
// Se NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY
// estiverem definidos no .env.local → app roda nativo no Supabase.
// Se estiverem vazios/ausentes → app roda em MODO DEMO (localStorage).
// ═══════════════════════════════════════════════════════════
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = (
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_PROJECT_URL ||
  ""
).trim();

const SUPABASE_ANON_KEY = (
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_KEY ||
  ""
).trim();

/**
 * Retorna true apenas quando as DUAS chaves estão presentes
 * (sem placeholder "your-..." — o .env.example usa placeholders).
 */
export function isSupabaseConfigured(): boolean {
  return (
    SUPABASE_URL.length > 10 &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_URL.includes("your-") &&
    !SUPABASE_ANON_KEY.includes("your-")
  );
}

let client: SupabaseClient | null = null;
let adminClient: SupabaseClient | null = null;

/** Cliente único do Supabase (browser). Retorna null em Modo Demo. */
export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: "trocabairro:auth",
      },
    });
  }
  return client;
}

/**
 * Cliente administrativo server-only (Service Role).
 * Usado apenas em API routes do servidor (cron cleanup seguro, webhook pagamento)
 * para não sofrer bloqueio de RLS anon. Nunca exposto ao navegador.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  if (typeof window !== "undefined") return null;
  if (!isSupabaseConfigured()) return null;
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceKey || serviceKey.length < 20 || serviceKey.includes("your-")) {
    return null;
  }
  if (!adminClient) {
    adminClient = createClient(SUPABASE_URL, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return adminClient;
}

/** Modo atual da aplicação (para exibir avisos de demo, etc.) */
export function appMode(): "supabase" | "demo" {
  return isSupabaseConfigured() ? "supabase" : "demo";
}
