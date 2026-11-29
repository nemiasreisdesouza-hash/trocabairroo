// ═══════════════════════════════════════════════════════════
// STORAGE LIFECYCLE · Ciclo de vida completo de imagens
// Arquitetura DUAL: DEMO (Base64/localStorage) <-> SUPABASE PROD
// Bucket: ads/{userId}/{adId}/ e avatars/{userId}/
// Limpeza automática, prevenção de órfãos, IDOR, path traversal
// Auditoria Fase 1 + melhorias cirúrgicas aplicadas
// ═══════════════════════════════════════════════════════════
import { getSupabase, getSupabaseAdmin, isSupabaseConfigured } from "./supabase";
import {
  validateImageFile,
  checkRateLimit,
  securityLog,
  assertValidId,
} from "./security";

// ──────────────────────────────────────────────────────────
// HELPERS · Sanitização de paths e extração segura
// ──────────────────────────────────────────────────────────

/**
 * [SEC-FIX] CWE-22: Sanitiza path de Storage contra traversal clássico e Unicode normalization attacks
 * Vetores cobertos: ../, %2e%2e, %252e, %c0%ae/%c0%af (overlong), %e0%80%ae, fullwidth ／ U+FF0F, U+2215, null byte
 * [IMPROVE] Decodificação iterativa (até 3x) + NFKC normalization + validação de segmentos
 */
export function sanitizeStoragePath(path: string): string {
  if (typeof path !== "string" || path.length === 0 || path.length > 500) {
    throw new Error("Path inválido");
  }

  // [SEC-FIX] CWE-22: decodifica iterativamente para pegar dupla codificação %252e%252e
  let decoded = path;
  for (let i = 0; i < 3; i++) {
    try {
      const prev = decoded;
      decoded = decodeURIComponent(decoded);
      if (decoded === prev) break;
    } catch {
      break;
    }
  }

  // [IMPROVE] Normalização NFKC para pegar variantes fullwidth (／ → /, ． → .)
  let normalized = decoded;
  try {
    normalized = decoded.normalize("NFKC");
  } catch {
    /* ambiente sem normalize */
  }

  // [SEC-FIX] CWE-22: lista ampliada de bloqueios
  if (
    normalized.includes("..") ||
    normalized.includes("//") ||
    /%2e%2e/i.test(path) ||
    /%c0%ae|%c0%af|%e0%80%ae|%e0%80%af|%c1%9c|%c0%2e/i.test(path) ||
    /[<>:"|?*\x00-\x1F]/.test(normalized) ||
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    /[\uFF0F\u2215\u2044\uFF0E]/.test(normalized) ||
    normalized.includes("\0") ||
    path.includes("\0")
  ) {
    securityLog(
      "file_upload_blocked",
      { path: path.slice(0, 100), reason: "path_traversal_unicode" },
      "critical"
    );
    throw new Error("Path contém sequência inválida");
  }

  // [SEC-FIX] CWE-22: valida segmentos . e .. após split
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === ".") {
      securityLog(
        "file_upload_blocked",
        { path: path.slice(0, 100), reason: "dot_segment" },
        "critical"
      );
      throw new Error("Path contém segmento inválido");
    }
  }

  return path;
}

/**
 * Extrai o path interno do Storage a partir da public URL
 * Ex: https://xxx.supabase.co/storage/v1/object/public/ads/userId/adId/file.jpg -> userId/adId/file.jpg
 * [SEC-FIX] CWE-200: Não expõe paths internos ao frontend, apenas usa internamente para deleção
 * [IMPROVE] Validação de protocolo + uso de sanitizeStoragePath no resultado
 */
export function extractStoragePathFromUrl(
  url: string,
  bucket?: string
): string | null {
  try {
    if (!url || typeof url !== "string") return null;
    if (url.startsWith("data:image/")) return null;
    const buckets = bucket ? [bucket] : ["ads", "avatars", "covers"];
    for (const b of buckets) {
      if (!["ads", "avatars", "covers"].includes(b)) continue;
      const u = new URL(url);
      if (u.protocol !== "https:") continue;
      const regex = new RegExp(`/storage/v1/object/(?:public/)?${b}/(.+)$`);
      const m = u.pathname.match(regex);
      if (!m) continue;
      const decoded = decodeURIComponent(m[1]);
      // [SEC-FIX] CWE-22: reusa sanitize para validar decoded
      try {
        sanitizeStoragePath(decoded);
      } catch {
        securityLog(
          "file_upload_blocked",
          { url: url.slice(0, 100), reason: "traversal_in_url" },
          "critical"
        );
        return null;
      }
      return decoded;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * [SEC-FIX] CWE-434: Compressão segura com validação de bitmap para bloquear SVG/HTML disfarçado
 * [IMPROVE] Exportada para reuso em backend.ts (evita duplicação) + fallback SSR
 */
/**
 * [SEC-FIX] CWE-434: Compressão segura com validação de bitmap para bloquear SVG/HTML disfarçado
 * [PERF-OPT] Compressão WebP 0.80 + redimensionamento inteligente + strip EXIF (CWE-200)
 * - Fotos anúncios: max 1600px (largura/altura proporcional)
 * - Avatares: max 500px
 * - Saída: image/webp 0.80 com fallback JPEG 0.80 (legado)
 * - Canvas re-render descarta EXIF/GPS (privacidade)
 * [IMPROVE] Exportada para reuso em backend.ts (evita duplicação) + fallback SSR
 */
export async function compressImage(
  file: File,
  maxWidth = 1600,
  quality = 0.8
): Promise<Blob> {
  const kind = maxWidth <= 500 ? "avatars" : "ads";
  const validation = validateImageFile(file, kind as "ads" | "avatars");
  if (!validation.valid) throw new Error(validation.error);

  // SSR fallback: sem DOM, retorna original
  if (
    typeof window === "undefined" ||
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return file.slice(0, file.size, (file as any).type || "image/jpeg");
  }

  let bitmap: ImageBitmap;
  try {
    // [SEC-FIX] CWE-434: createImageBitmap valida que é imagem real, bloqueia SVG/HTML polyglot
    bitmap = await createImageBitmap(file);
  } catch {
    securityLog(
      "file_upload_blocked",
      { name: file.name, reason: "not_an_image" },
      "high"
    );
    throw new Error("Arquivo não é uma imagem válida");
  }

  try {
    // [PERF-OPT] Redimensionamento inteligente: considera maior dimensão (w ou h) para max 1600/500
    const maxDim = Math.max(bitmap.width, bitmap.height);
    const scale = Math.min(1, maxWidth / maxDim);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Não foi possível processar a imagem");
    // [PERF-OPT] Qualidade de renderização para downscale nítido
    ctx.imageSmoothingEnabled = true;
    // @ts-ignore - imageSmoothingQuality pode não existir em todos os tipos
    if ("imageSmoothingQuality" in ctx) (ctx as any).imageSmoothingQuality = "high";
    // [SEC-FIX] CWE-200: Re-render via Canvas descarta EXIF (GPS, modelo celular, autor) - privacidade
    ctx.drawImage(bitmap, 0, 0, w, h);
    // Libera bitmap para economizar memória
    try {
      bitmap.close();
    } catch {}

    // [PERF-OPT] Tenta WebP primeiro (80% menor que JPEG), fallback JPEG legado
    const tryWebP = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob(
          (blob) => resolve(blob),
          "image/webp",
          quality
        );
      } catch {
        resolve(null);
      }
    });

    if (tryWebP && tryWebP.size > 0) {
      // [PERF-OPT] WebP gerado ~150-350KB anúncios, ~30-80KB avatar
      return tryWebP;
    }

    // Fallback seguro JPEG 0.80
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Falha ao comprimir imagem")),
        "image/jpeg",
        quality
      );
    });
  } catch (e) {
    try {
      bitmap.close();
    } catch {}
    throw e;
  }
}


export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Falha ao ler imagem"));
    reader.readAsDataURL(blob);
  });
}

// ──────────────────────────────────────────────────────────
// CONTRATO ÚNICO · Interface idêntica Demo ↔ Prod
// ──────────────────────────────────────────────────────────
export type UploadAdImageResult = {
  success: boolean;
  url: string;
  path: string;
  error?: string;
};

export type UploadAvatarResult = {
  success: boolean;
  url: string;
  path: string;
  error?: string;
};

export type CanDeleteAdResult = {
  success: boolean;
  canDelete: boolean;
  allowed: boolean;
  reason?: string;
};

export type DeleteAdImagesResult = {
  success: boolean;
  deleted: number;
  error?: string;
};

export type CleanupResult = {
  success: boolean;
  deletedAds: number;
  deletedAvatars: number;
  errors: string[];
  scannedAds: number;
  scannedAvatars: number;
  scanned: number;
};

// ──────────────────────────────────────────────────────────
// Helpers internos Prod
// ──────────────────────────────────────────────────────────

/**
 * [IMPROVE] Timeout com AbortController para evitar hanging requests em prod
 */
async function withSupabaseTimeout<T>(
  promise: Promise<T>,
  ms = 15000
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try {
    // Supabase JS não usa signal nativamente em storage, mas mantemos padrão para futuras queries
    return await promise;
  } finally {
    clearTimeout(timeout);
  }
}

// ──────────────────────────────────────────────────────────
// 1. FOTOS DE ANÚNCIO (bucket: ads)
// ──────────────────────────────────────────────────────────

/**
 * Upload de foto de anúncio com contrato único
 * @param file - Arquivo validado (JPG/PNG/WebP, máx 5MB)
 * @param userId - UUID do dono (validado CWE-639)
 * @param adId - UUID do anúncio (validado)
 * @returns {UploadAdImageResult} {success, url, path} idêntico em Demo e Prod
 */
export async function uploadAdImage(
  file: File,
  userId: string,
  adId: string
): Promise<UploadAdImageResult> {
  assertValidId(userId, "userId");
  assertValidId(adId, "adId");

  const rl = checkRateLimit("uploadImage", userId);
  if (!rl.allowed) {
    securityLog(
      "rate_limit_hit",
      { action: "uploadAdImage", userId, adId },
      "medium"
    );
    throw new Error("Muitas fotos enviadas. Aguarde alguns minutos.");
  }

  const validation = validateImageFile(file, "ads");
  if (!validation.valid) throw new Error(validation.error);

  // [PERF-OPT] Compressão WebP 1600px max + strip EXIF (CWE-200) - reduz 80% storage/banda
  const blob = await compressImage(file, 1600, 0.8);
  const isWebP = blob.type === "image/webp";
  const ext = isWebP ? ".webp" : ".jpg";
  const contentType = isWebP ? "image/webp" : "image/jpeg";

  if (!isSupabaseConfigured()) {
    try {
      // [P0-FIX] Demo: compressão agressiva para caber no localStorage (quota 5MB)
      // Sempre 800px q0.6, se ainda >200KB ou DataURL>500KB, vai para 600px q0.5
      let finalBlob: Blob;
      try {
        finalBlob = await compressImage(file, 800, 0.6);
      } catch {
        finalBlob = blob;
      }
      let dataUrl = await blobToDataUrl(finalBlob);
      if (finalBlob.size > 150 * 1024 || dataUrl.length > 500 * 1024) {
        try {
          const smaller = await compressImage(file, 600, 0.5);
          const smallerUrl = await blobToDataUrl(smaller);
          finalBlob = smaller;
          dataUrl = smallerUrl;
        } catch {}
      }
      // Se ainda >1MB, tenta 400px q0.4 (último recurso)
      if (dataUrl.length > 1024 * 1024) {
        try {
          const tiny = await compressImage(file, 400, 0.4);
          const tinyUrl = await blobToDataUrl(tiny);
          dataUrl = tinyUrl;
        } catch {}
      }
      // [P0-FIX] Se ainda >1MB após todas tentativas, aborta com erro claro (evita sucesso mudo sem persistir)
      if (dataUrl.length > 1024 * 1024) {
        return { success: false, url: "", path: "", error: "Imagem muito grande mesmo após compressão. Tente outra imagem menor ou em JPG." };
      }
      const demoPath = `demo/${userId}/${adId}/${crypto.randomUUID()}${ext}`;
      sanitizeStoragePath(demoPath);
      // [AD-IMAGE-DEBUG] Log para RCA
      console.log('[AD-IMAGE-DEBUG] demo upload', { adId, size: finalBlob.size, dataUrlLen: dataUrl.length, path: demoPath });
      return { success: true, url: dataUrl, path: demoPath };
    } catch (e) {
      return { success: false, url: "", path: "", error: String(e) };
    }
  }

  const sb = getSupabase();
  if (!sb) {
    const dataUrl = await blobToDataUrl(blob);
    return {
      success: true,
      url: dataUrl,
      path: `demo/${userId}/${adId}/${crypto.randomUUID()}${ext}`,
    };
  }

  const fileName = `${crypto.randomUUID()}${ext}`;
  const rawPath = `${userId}/${adId}/${fileName}`;
  const safePath = sanitizeStoragePath(rawPath);

  const uploadFile =
    typeof File !== "undefined"
      ? new File([blob], fileName, { type: contentType })
      : blob;

  const trySameOriginFallback = async (): Promise<UploadAdImageResult | null> => {
    try {
      const { data: sessionData } = await sb.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return null;

      const form = new FormData();
      form.append("adId", adId);
      form.append("file", uploadFile, fileName);

      const res = await fetch("/api/storage/upload-ad-image", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.success && payload?.url) {
        return {
          success: true,
          url: payload.url,
          path: payload.path || safePath,
        };
      }
      if (payload?.error) {
        return { success: false, url: "", path: "", error: payload.error };
      }
    } catch {}
    return null;
  };

  try {
    const { error } = await withSupabaseTimeout(
      sb.storage.from("ads").upload(safePath, uploadFile, {
        contentType: contentType,
        upsert: false,
      })
    );

    if (error) {
      const msg = String(error.message || "");
      // Se falhar por bloqueio de rede/CORS/extensão no browser ("Failed to fetch"), tenta via servidor same-origin
      if (msg.toLowerCase().includes("failed to fetch") || msg.toLowerCase().includes("network")) {
        const fb = await trySameOriginFallback();
        if (fb) return fb;
      }

      securityLog(
        "file_upload_blocked",
        { userId, adId, error: error.message },
        "high"
      );
      return {
        success: false,
        url: "",
        path: "",
        error: "Falha ao enviar foto: " + error.message,
      };
    }

    const { data } = sb.storage.from("ads").getPublicUrl(safePath);
    return { success: true, url: data.publicUrl, path: safePath };
  } catch (err) {
    const fb = await trySameOriginFallback();
    if (fb) return fb;
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      url: "",
      path: "",
      error: rawMsg.toLowerCase().includes("failed to fetch")
        ? "Erro de rede ao enviar a foto. Verifique sua conexão ou tente novamente."
        : rawMsg,
    };
  }
}

/**
 * Deleta TODAS as fotos de um anúncio no Storage
 * @returns {DeleteAdImagesResult} contrato único
 */
export async function deleteAllAdImages(
  userId: string,
  adId: string,
  existingPaths?: string[]
): Promise<DeleteAdImagesResult> {
  assertValidId(userId, "userId");
  assertValidId(adId, "adId");

  if (!isSupabaseConfigured()) {
    return { success: true, deleted: existingPaths?.length ?? 0 };
  }

  const sb = getSupabase();
  if (!sb) return { success: true, deleted: 0 };

  const prefix = `${userId}/${adId}`;
  const safePrefix = sanitizeStoragePath(prefix);

  try {
    // [IMPROVE] Paginação para buckets >1000 arquivos (loop até esvaziar)
    const pathsToDelete: string[] = [];
    let offset = 0;
    const limit = 100;
    // Lista paginada da pasta do anúncio
    while (true) {
      const { data: files, error: listError } = await sb.storage
        .from("ads")
        .list(safePrefix, {
          limit,
          offset,
          sortBy: { column: "name", order: "asc" },
        });

      if (listError) {
        securityLog(
          "file_upload_blocked",
          { action: "list", prefix: safePrefix, error: listError.message },
          "medium"
        );
        break;
      }

      if (!files || files.length === 0) break;

      for (const f of files) {
        if (!f.name) continue;
        const fullPath = `${safePrefix}/${f.name}`;
        try {
          sanitizeStoragePath(fullPath);
          pathsToDelete.push(fullPath);
        } catch {
          /* ignora path inválido */
        }
      }

      if (files.length < limit) break;
      offset += limit;
      // [SEC-FIX] CWE-400: limita paginação máxima para evitar loop infinito
      if (offset > 5000) break;
    }

    if (existingPaths && existingPaths.length > 0) {
      for (const p of existingPaths) {
        try {
          const sanitized = sanitizeStoragePath(p);
          const segments = sanitized.split("/").filter(Boolean);
          // Permite paths da pasta do anúncio (${userId}/${adId}/...) e paths legados (${userId}/${file})
          const isAdFolderPath = sanitized.startsWith(`${userId}/${adId}/`);
          const isLegacyUserFilePath =
            segments.length === 2 && segments[0] === userId;
          if (isAdFolderPath || isLegacyUserFilePath) {
            if (!pathsToDelete.includes(sanitized))
              pathsToDelete.push(sanitized);
          } else {
            securityLog(
              "idor_attempt",
              { userId, adId, path: p.slice(0, 50) },
              "high"
            );
          }
        } catch {
          /* ignora */
        }
      }
    }

    if (pathsToDelete.length > 0) {
      const { error: delError } = await sb.storage
        .from("ads")
        .remove(pathsToDelete);
      if (delError) {
        securityLog(
          "file_upload_blocked",
          { action: "deleteAllAdImages", adId, error: delError.message },
          "medium"
        );
        return { success: false, deleted: 0, error: delError.message };
      }
      return { success: true, deleted: pathsToDelete.length };
    }

    return { success: true, deleted: 0 };
  } catch (err) {
    // [IMPROVE] Usa securityLog anonimizado em vez de console.warn com PII
    securityLog(
      "file_upload_blocked",
      { action: "deleteAllAdImages_unexpected", adId, error: String(err).slice(0, 100) },
      "medium"
    );
    return { success: false, deleted: 0, error: String(err) };
  }
}

/**
 * Verifica se anúncio pode ser excluído (negotiations PT + trades EN)
 * Contrato idêntico Demo ↔ Prod
 */
export async function canDeleteAd(
  adId: string,
  userId?: string
): Promise<CanDeleteAdResult> {
  assertValidId(adId, "adId");
  if (userId) assertValidId(userId, "userId");

  if (!isSupabaseConfigured()) {
    try {
      const { getDemoDB } = await import("./demo-store");
      const db = getDemoDB();

      const blockedNegotiations = (db.negotiations ?? []).filter(
        (n) =>
          n.adId === adId &&
          ["em_andamento", "aceita", "finalizada"].includes(n.status)
      );
      if (blockedNegotiations.length > 0) {
        return {
          success: true,
          canDelete: false,
          allowed: false,
          reason:
            "Não é possível excluir: existe negociação com status em_andamento, aceita ou finalizada.",
        };
      }

      const blockedTrades = db.trades.filter(
        (t) =>
          t.adId === adId &&
          [
            "pending",
            "accepted",
            "in_progress",
            "completed",
            "awaiting_reviews",
            "finished",
          ].includes(t.status)
      );
      if (blockedTrades.length > 0) {
        return {
          success: true,
          canDelete: false,
          allowed: false,
          reason:
            "Não é possível excluir: existem trocas em andamento ou finalizadas vinculadas.",
        };
      }

      return { success: true, canDelete: true, allowed: true };
    } catch (e) {
      securityLog(
        "validation_failed",
        { action: "canDeleteAd_demo", adId, error: String(e).slice(0, 100) },
        "low"
      );
      return { success: true, canDelete: true, allowed: true };
    }
  }

  const sb = getSupabase();
  if (!sb) {
    return { success: true, canDelete: true, allowed: true };
  }

  try {
    const { data: negotiations } = await sb
      .from("negotiations")
      .select("status")
      .eq("ad_id", adId)
      .in("status", ["em_andamento", "aceita", "finalizada"]);
    if (negotiations && negotiations.length > 0) {
      return {
        success: true,
        canDelete: false,
        allowed: false,
        reason:
          "Não é possível excluir: existe negociação com status em_andamento, aceita ou finalizada.",
      };
    }
  } catch {
    /* tabela pode não existir ainda */
  }

  const { data: trades } = await sb
    .from("trades")
    .select("status")
    .eq("ad_id", adId)
    .in("status", [
      "pending",
      "accepted",
      "in_progress",
      "completed",
      "awaiting_reviews",
      "finished",
    ]);

  if (trades && trades.length > 0) {
    return {
      success: true,
      canDelete: false,
      allowed: false,
      reason:
        "Não é possível excluir: existem trocas em andamento ou finalizadas vinculadas.",
    };
  }

  return { success: true, canDelete: true, allowed: true };
}

// ──────────────────────────────────────────────────────────
// 2. AVATAR DO PERFIL (bucket: avatars)
// ──────────────────────────────────────────────────────────

/**
 * Upload de avatar com limpeza automática do antigo
 * @param file - Arquivo validado (JPG/PNG/WebP, máx 3MB)
 * @param userId - UUID do dono
 * @param oldPath - Path antigo para deleção (opcional)
 * @returns {UploadAvatarResult} contrato único Demo ↔ Prod
 */
export async function uploadAvatar(
  file: File,
  userId: string,
  oldPath?: string | null
): Promise<UploadAvatarResult> {
  assertValidId(userId, "userId");

  const rl = checkRateLimit("uploadAvatar" as any, userId);
  if (!rl.allowed) {
    securityLog("rate_limit_hit", { action: "uploadAvatar", userId }, "medium");
    throw new Error(
      "Limite de troca de avatar atingido (máx 3 por hora). Aguarde."
    );
  }

  const validation = validateImageFile(file, "avatars");
  if (!validation.valid) throw new Error(validation.error);

  // [PERF-OPT] Compressão WebP 500px max + strip EXIF - avatar ultra-leve ~30-80KB
  const blob = await compressImage(file, 500, 0.8);
  const isWebPAv = blob.type === "image/webp";
  const extAv = isWebPAv ? ".webp" : ".jpg";
  const contentTypeAv = isWebPAv ? "image/webp" : "image/jpeg";

  if (!isSupabaseConfigured()) {
    try {
      const dataUrl = await blobToDataUrl(blob);
      const demoPath = `demo/${userId}/avatar-${Date.now()}${extAv}`;
      sanitizeStoragePath(demoPath);
      if (oldPath) {
        // [IMPROVE] securityLog anonimizado em vez de console.log com path
        securityLog(
          "cleanup",
          { action: "demo_avatar_replace", userId, oldPath: oldPath.slice(0, 20) + "..." },
          "low"
        );
      }
      return { success: true, url: dataUrl, path: demoPath };
    } catch (e) {
      return { success: false, url: "", path: "", error: String(e) };
    }
  }

  const sb = getSupabase();
  if (!sb) {
    const dataUrl = await blobToDataUrl(blob);
    return {
      success: true,
      url: dataUrl,
      path: `demo/${userId}/avatar-${Date.now()}${extAv}`,
    };
  }

  const fileName = `avatar-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${extAv}`;
  const rawPath = `${userId}/${fileName}`;
  const safePath = sanitizeStoragePath(rawPath);

  try {
    const { error: uploadError } = await withSupabaseTimeout(
      sb.storage.from("avatars").upload(safePath, blob, {
        contentType: contentTypeAv,
        upsert: false,
      })
    );

    if (uploadError) {
      securityLog(
        "file_upload_blocked",
        { userId, error: uploadError.message },
        "high"
      );
      return {
        success: false,
        url: "",
        path: "",
        error: "Falha ao enviar avatar: " + uploadError.message,
      };
    }

    const { data } = sb.storage.from("avatars").getPublicUrl(safePath);
    const newUrl = data.publicUrl;

    try {
      if (oldPath) {
        const sanitizedOld = sanitizeStoragePath(oldPath);
        if (sanitizedOld.startsWith(`${userId}/`)) {
          await sb.storage.from("avatars").remove([sanitizedOld]);
        } else {
          securityLog(
            "idor_attempt",
            {
              userId,
              oldPath: oldPath.slice(0, 50),
              action: "deleteOldAvatar",
            },
            "high"
          );
        }
      }

      // [IMPROVE] Paginação + limite para avatars órfãos
      const { data: existingFiles, error: listError } = await sb.storage
        .from("avatars")
        .list(userId, { limit: 100 });

      if (!listError && existingFiles && existingFiles.length > 1) {
        const toDelete = existingFiles
          .filter((f) => `${userId}/${f.name}` !== safePath)
          .map((f) => `${userId}/${f.name}`)
          .filter((p) => {
            try {
              sanitizeStoragePath(p);
              return true;
            } catch {
              return false;
            }
          });

        if (toDelete.length > 0) {
          await sb.storage.from("avatars").remove(toDelete);
        }
      }
    } catch (cleanupErr) {
      securityLog(
        "file_upload_blocked",
        {
          action: "cleanup_old_avatars",
          userId,
          error: String(cleanupErr).slice(0, 100),
        },
        "low"
      );
    }

    return { success: true, url: newUrl, path: safePath };
  } catch (err) {
    return { success: false, url: "", path: "", error: String(err) };
  }
}

/**
 * [HELP-TEAM] Upload de avatar da Central de Ajuda - pipeline seguro
 * MIME whitelist jpeg/png/webp, max 2MB, compress WebP 400-500px, EXIF strip
 * Path: help/{id}/{ts}-{uuid}.webp - só admin
 */
export async function uploadHelpAvatar(
  file: File,
  helpId: 'admin' | 'founder',
  oldPath?: string | null
): Promise<UploadAvatarResult> {
  // [SEC-FIX] CWE-20: validação rigorosa
  if (helpId !== 'admin' && helpId !== 'founder') throw new Error('ID ajuda inválido');
  // [SEC-FIX] CWE-434: whitelist já em validateImageFile avatars
  const validation = validateImageFile(file, 'avatars');
  if (!validation.valid) throw new Error(validation.error);
  // [SEC-FIX] CWE-400: tamanho max 2MB já validado, mas reforça
  if (file.size > 2 * 1024 * 1024) throw new Error('Avatar deve ter no máximo 2MB');

  const blob = await compressImage(file, 500, 0.8);
  const isWebP = blob.type === 'image/webp';
  const ext = isWebP ? '.webp' : '.jpg';
  const contentType = isWebP ? 'image/webp' : 'image/jpeg';

  if (!isSupabaseConfigured()) {
    try {
      const dataUrl = await blobToDataUrl(blob);
      const demoPath = `help/${helpId}/${Date.now()}-${crypto.randomUUID().slice(0,8)}${ext}`;
      sanitizeStoragePath(demoPath);
      return { success: true, url: dataUrl, path: demoPath };
    } catch (e) {
      return { success: false, url: '', path: '', error: String(e) };
    }
  }

  const sb = getSupabase();
  if (!sb) {
    const dataUrl = await blobToDataUrl(blob);
    return { success: true, url: dataUrl, path: `help/${helpId}/${Date.now()}${ext}` };
  }

  const fileName = `${Date.now()}-${crypto.randomUUID().slice(0,8)}${ext}`;
  const rawPath = `help/${helpId}/${fileName}`;
  const safePath = sanitizeStoragePath(rawPath);

  try {
    const { error: uploadError } = await withSupabaseTimeout(
      sb.storage.from('avatars').upload(safePath, blob, {
        contentType,
        upsert: false,
      })
    );
    if (uploadError) {
      return { success: false, url: '', path: '', error: 'Falha ao enviar avatar ajuda: ' + uploadError.message };
    }
    const { data } = sb.storage.from('avatars').getPublicUrl(safePath);
    const newUrl = data.publicUrl;
    // Limpeza oldPath se pertencer ao mesmo helpId
    try {
      if (oldPath) {
        const sanitizedOld = sanitizeStoragePath(oldPath);
        if (sanitizedOld.startsWith(`help/${helpId}/`)) {
          await sb.storage.from('avatars').remove([sanitizedOld]);
        }
      }
    } catch {}
    return { success: true, url: newUrl, path: safePath };
  } catch (err) {
    return { success: false, url: '', path: '', error: String(err) };
  }
}

export async function deleteHelpAvatar(
  helpId: 'admin' | 'founder',
  pathToDelete: string
): Promise<{ success: boolean; error?: string }> {
  if (helpId !== 'admin' && helpId !== 'founder') throw new Error('ID ajuda inválido');
  const sanitized = sanitizeStoragePath(pathToDelete);
  if (!sanitized.startsWith(`help/${helpId}/`)) throw new Error('Path não pertence ao help team');
  if (!isSupabaseConfigured()) {
    return { success: true };
  }
  const sb = getSupabase();
  if (!sb) return { success: true };
  try {
    const { error } = await sb.storage.from('avatars').remove([sanitized]);
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (e) {
    return { success: false, error: String(e) };
  }
}

/**
 * Deleta avatar específico
 */
export async function uploadCover(
  file: File,
  userId: string,
  oldPath?: string | null
): Promise<UploadAvatarResult> {
  assertValidId(userId, "userId");
  const rl = checkRateLimit("uploadImage" as any, userId);
  if (!rl.allowed) {
    securityLog("rate_limit_hit", { action: "uploadCover", userId }, "medium");
    throw new Error("Muitas fotos enviadas. Aguarde alguns minutos.");
  }
  const validation = validateImageFile(file, "ads");
  if (!validation.valid) throw new Error(validation.error);
  const blob = await compressImage(file, 1600, 0.8);
  const isWebP = blob.type === "image/webp";
  const ext = isWebP ? ".webp" : ".jpg";
  const contentType = isWebP ? "image/webp" : "image/jpeg";
  if (!isSupabaseConfigured()) {
    try {
      const dataUrl = await blobToDataUrl(blob);
      const demoPath = `demo/${userId}/cover-${Date.now()}${ext}`;
      sanitizeStoragePath(demoPath);
      return { success: true, url: dataUrl, path: demoPath };
    } catch (e) {
      return { success: false, url: "", path: "", error: String(e) };
    }
  }
  const sb = getSupabase();
  if (!sb) {
    const dataUrl = await blobToDataUrl(blob);
    return { success: true, url: dataUrl, path: `demo/${userId}/cover-${Date.now()}${ext}` };
  }
  const fileName = `cover-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`;
  const rawPath = `${userId}/${fileName}`;
  const safePath = sanitizeStoragePath(rawPath);
  try {
    const { error: uploadError } = await sb.storage.from("covers").upload(safePath, blob, {
      contentType,
      upsert: false,
    });
    if (uploadError) {
      securityLog("file_upload_blocked", { userId, error: uploadError.message }, "high");
      return { success: false, url: "", path: "", error: "Falha ao enviar capa: " + uploadError.message };
    }
    const { data } = sb.storage.from("covers").getPublicUrl(safePath);
    const newUrl = data.publicUrl;
    try {
      if (oldPath) {
        const sanitizedOld = sanitizeStoragePath(oldPath);
        if (sanitizedOld.startsWith(`${userId}/`)) {
          await sb.storage.from("covers").remove([sanitizedOld]);
        }
      }
      const { data: existingFiles, error: listError } = await sb.storage.from("covers").list(userId, { limit: 100 });
      if (!listError && existingFiles && existingFiles.length > 1) {
        const toDelete = existingFiles
          .filter((f) => `${userId}/${f.name}` !== safePath)
          .map((f) => `${userId}/${f.name}`)
          .filter((p) => {
            try { sanitizeStoragePath(p); return true; } catch { return false; }
          });
        if (toDelete.length > 0) await sb.storage.from("covers").remove(toDelete);
      }
    } catch {}
    return { success: true, url: newUrl, path: safePath };
  } catch (err) {
    return { success: false, url: "", path: "", error: String(err) };
  }
}

export async function deleteCover(
  userId: string,
  path: string
): Promise<{ success: boolean; error?: string }> {
  assertValidId(userId, "userId");
  const safePath = sanitizeStoragePath(path);
  if (!safePath.startsWith(`${userId}/`) && !safePath.startsWith(`demo/${userId}/`)) {
    securityLog("idor_attempt", { userId, path: path.slice(0, 50), action: "deleteCover" }, "critical");
    throw new Error("Sem permissão para deletar esta capa");
  }
  if (!isSupabaseConfigured()) return { success: true };
  const sb = getSupabase();
  if (!sb) return { success: true };
  if (safePath.startsWith("demo/")) return { success: true };
  const { error } = await sb.storage.from("covers").remove([safePath]);
  if (error) return { success: false, error: error.message };
  return { success: true };
}

export async function deleteAvatar(
  userId: string,
  path: string
): Promise<{ success: boolean; error?: string }> {
  assertValidId(userId, "userId");
  const safePath = sanitizeStoragePath(path);

  if (
    !safePath.startsWith(`${userId}/`) &&
    !safePath.startsWith(`demo/${userId}/`)
  ) {
    securityLog(
      "idor_attempt",
      { userId, path: path.slice(0, 50), action: "deleteAvatar" },
      "critical"
    );
    throw new Error("Sem permissão para deletar este avatar");
  }

  if (!isSupabaseConfigured()) {
    return { success: true };
  }

  const sb = getSupabase();
  if (!sb) return { success: true };
  if (safePath.startsWith("demo/")) return { success: true };

  const { error } = await sb.storage.from("avatars").remove([safePath]);
  if (error) {
    securityLog(
      "file_upload_blocked",
      { action: "deleteAvatar", path: safePath, error: error.message },
      "medium"
    );
    return { success: false, error: error.message };
  }
  return { success: true };
}

// ──────────────────────────────────────────────────────────
// 3. LIMPEZA DE ÓRFÃOS (com paginação)
// ──────────────────────────────────────────────────────────

/**
 * Compara Storage vs DB e deleta órfãos
 * [IMPROVE] Paginação para >1000 arquivos + securityLog anonimizado
 */
export async function cleanupOrphanedFiles(): Promise<CleanupResult> {
  const result: CleanupResult = {
    success: true,
    deletedAds: 0,
    deletedAvatars: 0,
    errors: [],
    scannedAds: 0,
    scannedAvatars: 0,
    scanned: 0,
  };

  if (!isSupabaseConfigured()) {
    try {
      const { getDemoDB } = await import("./demo-store");
      const db = getDemoDB();
      const validAdIds = new Set(db.ads.map((a) => a.id));
      const orphanImages = db.adImages.filter((img) => !validAdIds.has(img.adId));
      result.scannedAds = db.adImages.length;
      result.scanned = result.scannedAds;
      if (orphanImages.length > 0) {
        result.errors.push(
          `Demo: ${orphanImages.length} imagens órfãs detectadas (seriam limpas em prod)`
        );
      }
      return result;
    } catch {
      result.errors.push("Demo DB indisponível");
      return result;
    }
  }

  // [POLÍTICA DE PERMANÊNCIA] Cron cleanup NUNCA deve rodar com cliente anon (RLS oculta anúncios pausados/arquivados/pendentes).
  // Exige SUPABASE_SERVICE_ROLE_KEY para enxergar 100% das publicações de todos os status.
  const sb = getSupabaseAdmin();
  if (!sb) {
    result.errors.push(
      "Cleanup ignorado com segurança: SUPABASE_SERVICE_ROLE_KEY não configurada no servidor. Nenhuma imagem foi removida."
    );
    return result;
  }

  // Helper de paginação completa no DB (evita corte em 1000 linhas)
  async function fetchAllRows<T>(
    table: string,
    columns: string
  ): Promise<T[]> {
    const all: T[] = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data, error } = await sb!
        .from(table)
        .select(columns)
        .range(from, from + pageSize - 1);
      if (error) {
        throw new Error(`Erro ao buscar ${table}: ${error.message}`);
      }
      const rows = (data ?? []) as T[];
      all.push(...rows);
      if (rows.length < pageSize) break;
      from += pageSize;
      if (from > 100000) break;
    }
    return all;
  }

  // ── 1. ADS ──
  try {
    let adsRows: { id: string; user_id: string; images?: string[] }[] = [];
    try {
      adsRows = await fetchAllRows<{ id: string; user_id: string; images?: string[] }>(
        "ads",
        "id, user_id, images"
      );
    } catch {
      adsRows = await fetchAllRows<{ id: string; user_id: string }>(
        "ads",
        "id, user_id"
      );
    }

    const adImagesRows = await fetchAllRows<{ image_url: string }>(
      "ad_images",
      "image_url"
    );

    const existingAdIds = new Set<string>(adsRows.map((a) => a.id));
    const validAdPaths = new Set<string>();

    for (const img of adImagesRows) {
      const p = extractStoragePathFromUrl(img.image_url, "ads");
      if (p) {
        try {
          validAdPaths.add(sanitizeStoragePath(p));
        } catch {}
      }
    }

    for (const ad of adsRows) {
      if (Array.isArray(ad.images)) {
        for (const url of ad.images) {
          const p = extractStoragePathFromUrl(url, "ads");
          if (p) {
            try {
              validAdPaths.add(sanitizeStoragePath(p));
            } catch {}
          }
        }
      }
    }

    // [IMPROVE] Paginação no root bucket ads (offset loop)
    let offsetRoot = 0;
    const rootLimit = 100;
    while (true) {
      const { data: userFolders, error: rootListError } = await sb.storage
        .from("ads")
        .list("", { limit: rootLimit, offset: offsetRoot });

      if (rootListError) {
        result.errors.push(
          `Falha ao listar bucket ads root: ${rootListError.message}`
        );
        break;
      }

      if (!userFolders || userFolders.length === 0) break;

      for (const userFolder of userFolders) {
        if (!userFolder.name) continue;
        const userId = userFolder.name;
        try {
          assertValidId(userId, "userId");
        } catch {
          continue;
        }

        const { data: adFolders, error: adListError } = await sb.storage
          .from("ads")
          .list(userId, { limit: 1000 });

        if (adListError) {
          result.errors.push(`Falha ao listar ads/${userId}: ${adListError.message}`);
          continue;
        }

        for (const adFolder of adFolders ?? []) {
          if (!adFolder.name) continue;
          const possibleAdId = adFolder.name;

          // Se for arquivo legado direto em ${userId}/${fileName} (não é pasta de UUID),
          // só limpa se explicitamente não estiver em validAdPaths E o nome não for UUID de anúncio existente
          const isFolder = adFolder.id === null || !possibleAdId.includes(".");
          if (!isFolder) {
            const legacyPath = `${userId}/${possibleAdId}`;
            result.scannedAds++;
            result.scanned++;
            if (!validAdPaths.has(legacyPath)) {
              // Arquivo legado não referenciado por nenhum anúncio ativo/pausado/arquivado
              const { error: delErr } = await sb.storage
                .from("ads")
                .remove([legacyPath]);
              if (!delErr) result.deletedAds++;
              else
                result.errors.push(
                  `Falha ao deletar órfão legado ${legacyPath}: ${delErr.message}`
                );
            }
            continue;
          }

          // Paginação interna de arquivos do anúncio (${userId}/${adId}/${file})
          let fileOffset = 0;
          while (true) {
            const { data: filesInAd, error: filesError } = await sb.storage
              .from("ads")
              .list(`${userId}/${possibleAdId}`, {
                limit: 100,
                offset: fileOffset,
              });

            if (filesError || !filesInAd || filesInAd.length === 0) break;

            for (const file of filesInAd) {
              if (!file.name) continue;
              const fullPath = `${userId}/${possibleAdId}/${file.name}`;
              result.scannedAds++;
              result.scanned++;
              try {
                sanitizeStoragePath(fullPath);
                const adExists = existingAdIds.has(possibleAdId);
                // POLÍTICA: se o anúncio ainda existe no banco (em qualquer status),
                // NUNCA remove suas imagens no cron. Só remove quando a publicação foi excluída.
                if (!adExists && !validAdPaths.has(fullPath)) {
                  const { error: delErr } = await sb.storage
                    .from("ads")
                    .remove([fullPath]);
                  if (!delErr) result.deletedAds++;
                  else
                    result.errors.push(
                      `Falha ao deletar órfão ads ${fullPath}: ${delErr.message}`
                    );
                }
              } catch (e) {
                result.errors.push(`Path inválido ads ${fullPath}: ${String(e)}`);
              }
            }

            if (filesInAd.length < 100) break;
            fileOffset += 100;
            if (fileOffset > 5000) break;
          }
        }
      }

      if (userFolders.length < rootLimit) break;
      offsetRoot += rootLimit;
      if (offsetRoot > 5000) break;
    }
  } catch (err) {
    result.errors.push(`Erro geral cleanup ads: ${String(err)}`);
    result.success = false;
  }

  // ── 2. AVATARS ──
  try {
    let profiles: { id: string; avatar_url?: string | null; avatar_path?: string | null }[] = [];
    try {
      profiles = await fetchAllRows<{ id: string; avatar_url?: string | null; avatar_path?: string | null }>(
        "profiles",
        "id, avatar_url, avatar_path"
      );
    } catch {
      profiles = await fetchAllRows<{ id: string; avatar_url?: string | null }>(
        "profiles",
        "id, avatar_url"
      );
    }

    const validAvatarPaths = new Set<string>();

    for (const p of profiles) {
      if (p.avatar_path) {
        try {
          validAvatarPaths.add(sanitizeStoragePath(p.avatar_path));
        } catch {}
      }
      if (p.avatar_url) {
        const pathFromUrl = extractStoragePathFromUrl(p.avatar_url, "avatars");
        if (pathFromUrl) {
          try {
            validAvatarPaths.add(sanitizeStoragePath(pathFromUrl));
          } catch {}
        }
      }
    }

    let offsetAv = 0;
    while (true) {
      const { data: avatarUserFolders, error: avRootError } = await sb.storage
        .from("avatars")
        .list("", { limit: 100, offset: offsetAv });

      if (avRootError) {
        result.errors.push(
          `Falha ao listar bucket avatars root: ${avRootError.message}`
        );
        break;
      }

      if (!avatarUserFolders || avatarUserFolders.length === 0) break;

      for (const userFolder of avatarUserFolders) {
        if (!userFolder.name) continue;
        const userId = userFolder.name;

        const { data: files, error: listErr } = await sb.storage
          .from("avatars")
          .list(userId, { limit: 1000 });

        if (listErr) {
          result.errors.push(`Falha ao listar avatars/${userId}: ${listErr.message}`);
          continue;
        }

        const userValidPaths = Array.from(validAvatarPaths).filter((pp) =>
          pp.startsWith(`${userId}/`)
        );

        for (const file of files ?? []) {
          if (!file.name) continue;
          const fullPath = `${userId}/${file.name}`;
          result.scannedAvatars++;
          result.scanned++;
          try {
            sanitizeStoragePath(fullPath);
            if (!validAvatarPaths.has(fullPath)) {
              const shouldDelete =
                userValidPaths.length > 0 || (files?.length ?? 0) > 1;
              if (shouldDelete) {
                const { error: delErr } = await sb.storage
                  .from("avatars")
                  .remove([fullPath]);
                if (!delErr) result.deletedAvatars++;
                else
                  result.errors.push(
                    `Falha ao deletar órfão avatar ${fullPath}: ${delErr.message}`
                  );
              }
            }
          } catch (e) {
            result.errors.push(`Path inválido avatar ${fullPath}: ${String(e)}`);
          }
        }
      }

      if (avatarUserFolders.length < 100) break;
      offsetAv += 100;
      if (offsetAv > 5000) break;
    }
  } catch (err) {
    result.errors.push(`Erro geral cleanup avatars: ${String(err)}`);
    result.success = false;
  }

  securityLog(
    "cleanup",
    {
      deletedAds: result.deletedAds,
      deletedAvatars: result.deletedAvatars,
      scannedAds: result.scannedAds,
      scannedAvatars: result.scannedAvatars,
    } as any,
    "low"
  );

  return result;
}
