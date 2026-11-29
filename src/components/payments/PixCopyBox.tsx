"use client";

import { useState } from "react";
import { Copy, Check, QrCode, Info } from "lucide-react";
import toast from "react-hot-toast";

export type PixCopyBoxProps = {
  pixKey: string | null | undefined;
  pixReceiver?: string | null;
  valor?: number | null;
  referenceId?: string | null;
  copyLabel?: string;
  compact?: boolean;
};

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "-9999px";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export default function PixCopyBox({
  pixKey,
  pixReceiver,
  valor,
  referenceId,
  copyLabel = "Copiar chave PIX",
  compact = false,
}: PixCopyBoxProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!pixKey) return;
    const ok = await copyTextSafe(pixKey);
    if (ok) {
      setCopied(true);
      toast.success("Chave PIX copiada! Cole no app do seu banco.");
      setTimeout(() => setCopied(false), 3000);
    } else {
      toast.error("Não foi possível copiar automaticamente. Selecione e copie a chave abaixo.");
    }
  };

  if (!pixKey) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
        <Info className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
        <div>
          <p className="font-bold">Chave PIX não configurada no momento</p>
          <p className="text-amber-800 mt-0.5 leading-relaxed">
            Seu pedido está registrado e aguarda confirmação do pagamento ou liberação direta pelo Administrador.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`bg-gradient-to-br from-emerald-50 via-teal-50 to-green-50 border-2 border-emerald-200 rounded-2xl ${
        compact ? "p-3" : "p-4"
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0">
            <QrCode className="w-4 h-4" />
          </div>
          <div>
            <p className="text-xs font-black text-emerald-950 uppercase tracking-wide">
              Pagamento via PIX
            </p>
            {pixReceiver && (
              <p className="text-[11px] text-emerald-800 font-medium">
                Favorecido: <strong>{pixReceiver}</strong>
              </p>
            )}
          </div>
        </div>
        {typeof valor === "number" && valor > 0 && (
          <div className="text-right">
            <span className="text-[10px] text-emerald-700 font-bold uppercase block">
              Valor
            </span>
            <span className="text-sm font-black text-emerald-950">
              R$ {valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
            </span>
          </div>
        )}
      </div>

      {/* Caixa selecionável da chave PIX */}
      <div className="bg-white border border-emerald-200 rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 mb-2.5">
        <code className="text-xs sm:text-sm font-bold text-gray-900 break-all select-all">
          {pixKey}
        </code>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copiar chave PIX"
          className="p-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700 flex-shrink-0 transition-colors"
          title="Copiar chave PIX"
        >
          {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
        </button>
      </div>

      <button
        type="button"
        onClick={handleCopy}
        className={`w-full py-2.5 px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer ${
          copied
            ? "bg-emerald-600 text-white shadow-sm"
            : "bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm"
        }`}
      >
        {copied ? (
          <>
            <Check className="w-4 h-4" />
            Chave PIX copiada!
          </>
        ) : (
          <>
            <Copy className="w-4 h-4" />
            {copyLabel}
          </>
        )}
      </button>

      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-emerald-800">
        <span>Abra o app do seu banco → PIX → Colar chave.</span>
        {referenceId && (
          <span className="font-mono text-[10px] bg-white/80 border border-emerald-200 px-1.5 py-0.5 rounded">
            Ref: #{referenceId.slice(0, 8)}
          </span>
        )}
      </div>
    </div>
  );
}
