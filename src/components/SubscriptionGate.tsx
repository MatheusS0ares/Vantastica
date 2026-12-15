import { CopyText } from "@/components/CopyText";
import { WhatsAppIcon } from "@/components/icons";
import { formatCentsAsBRL } from "@/lib/currency";
import {
  formatDateKey,
  getBillingContact,
  PRICING,
  whatsappLink,
  type SubscriptionState,
} from "@/lib/subscription";

function renewLink(orgName?: string) {
  const { whatsappNumber } = getBillingContact();
  const who = orgName ? ` da van ${orgName}` : "";
  return whatsappLink(
    whatsappNumber,
    `Oi! Quero renovar a assinatura do VanTástica${who}.`,
  );
}

/**
 * Faixa no topo do app do motorista: aparece quando faltam poucos dias
 * pro fim do acesso ou durante a carência depois do vencimento.
 */
export function SubscriptionNotice({
  state,
  orgName,
}: {
  state: SubscriptionState;
  orgName?: string;
}) {
  let message: string | null = null;

  if (state.status === "ativa" && state.daysLeft <= 5) {
    message =
      state.daysLeft === 0
        ? "Seu acesso ao VanTástica vence hoje."
        : `Seu acesso ao VanTástica vence em ${state.daysLeft} dia${state.daysLeft === 1 ? "" : "s"} (${formatDateKey(state.accessUntil)}).`;
  }

  if (state.status === "carencia") {
    const remaining =
      state.graceDaysLeft === 0
        ? "O app fica liberado só até hoje."
        : `O app segue liberado por mais ${state.graceDaysLeft} dia${state.graceDaysLeft === 1 ? "" : "s"}.`;
    message = `Sua assinatura venceu em ${formatDateKey(state.accessUntil)}. ${remaining}`;
  }

  // Só aparece com o bloqueio desligado: ligado, a van vencida vê a tela
  // de renovação no lugar do app.
  if (state.status === "vencida") {
    message = `Sua assinatura venceu em ${formatDateKey(state.accessUntil)}. Renove para continuar usando o VanTástica.`;
  }

  if (!message) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-amber/10 px-4 py-2 text-sm text-amber">
      <span>{message}</span>
      <a
        href={renewLink(orgName)}
        target="_blank"
        rel="noopener noreferrer"
        className="font-semibold underline"
      >
        Renovar
      </a>
    </div>
  );
}

/**
 * Substitui o conteúdo do app do motorista quando a assinatura passou
 * da carência. Os dados continuam guardados — basta renovar.
 */
export function SubscriptionBlocked({
  state,
  orgName,
}: {
  state: Extract<SubscriptionState, { status: "vencida" }>;
  orgName?: string;
}) {
  const { pixKey } = getBillingContact();

  return (
    <div className="flex flex-1 flex-col gap-5 px-5 py-8">
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-xl font-bold text-navy">
          Sua assinatura venceu
        </h1>
        <p className="text-sm text-text">
          O acesso terminou em {formatDateKey(state.accessUntil)}. Seus
          alunos, rotas e histórico continuam guardados. Renove pra voltar
          a usar a rota e o financeiro.
        </p>
      </div>

      <div className="flex flex-col gap-1 rounded-card bg-surface p-4 shadow-card">
        <span className="text-sm text-muted">Plano mensal</span>
        <span className="font-heading text-2xl font-bold text-navy">
          {formatCentsAsBRL(PRICING.monthlyCents)}
          <span className="text-sm font-normal text-muted"> por mês</span>
        </span>
        <span className="text-sm text-muted">
          ou {formatCentsAsBRL(PRICING.yearlyCents)} por ano
        </span>
      </div>

      {pixKey && (
        <div className="flex flex-col gap-2 rounded-card bg-surface p-4 shadow-card">
          <span className="text-sm text-muted">Pague por Pix nesta chave</span>
          <span className="break-all font-medium text-navy">{pixKey}</span>
          <div>
            <CopyText text={pixKey} label="Copiar chave Pix" />
          </div>
          <span className="text-xs text-muted">
            Depois de pagar, mande o comprovante no WhatsApp pra liberar.
          </span>
        </div>
      )}

      <a
        href={renewLink(orgName)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-center gap-2 rounded-pill bg-[#25D366] px-6 py-3 font-medium text-white shadow-card transition hover:opacity-90"
      >
        <WhatsAppIcon size={18} />
        Renovar pelo WhatsApp
      </a>
    </div>
  );
}
