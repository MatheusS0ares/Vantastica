import { dateKeyInBrazil } from "@/lib/timezone";

/**
 * Preços de tabela do VanTástica (o que aparece na landing e na tela
 * de renovação). Valor combinado com uma van específica (ex.: fundador)
 * fica em organization_subscriptions.monthly_price_cents.
 */
export const PRICING = {
  trialDays: 30,
  monthlyCents: 3990,
  yearlyCents: 39900,
  founderMonthlyCents: 2990,
} as const;

/** Dias de carência depois do vencimento antes de bloquear o app. */
export const GRACE_DAYS = 7;

export const PLAN_LABELS: Record<string, string> = {
  teste: "Teste grátis",
  fundador: "Fundador",
  mensal: "Mensal",
  anual: "Anual",
  cortesia: "Cortesia",
};

export type SubscriptionState =
  | { status: "ativa"; accessUntil: string; daysLeft: number }
  | { status: "carencia"; accessUntil: string; daysOverdue: number; graceDaysLeft: number }
  | { status: "vencida"; accessUntil: string; daysOverdue: number }
  // Sem informação de assinatura (migration 0016 ainda não rodou, ou
  // admin impersonando): não restringe nada.
  | { status: "desconhecida" };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Diferença em dias inteiros entre duas datas "YYYY-MM-DD". */
function daysBetween(fromKey: string, toKey: string): number {
  const from = Date.parse(`${fromKey}T00:00:00Z`);
  const to = Date.parse(`${toKey}T00:00:00Z`);
  return Math.round((to - from) / DAY_MS);
}

/**
 * accessUntil é a data (YYYY-MM-DD) até a qual a van tem acesso,
 * inclusive — o maior entre fim do teste e "pago até".
 */
export function getSubscriptionState(
  accessUntil: string | null | undefined,
  today: string = dateKeyInBrazil(new Date()),
): SubscriptionState {
  if (!accessUntil) return { status: "desconhecida" };

  const diff = daysBetween(today, accessUntil);

  if (diff >= 0) {
    return { status: "ativa", accessUntil, daysLeft: diff };
  }

  const daysOverdue = -diff;
  if (daysOverdue <= GRACE_DAYS) {
    return {
      status: "carencia",
      accessUntil,
      daysOverdue,
      graceDaysLeft: GRACE_DAYS - daysOverdue,
    };
  }

  return { status: "vencida", accessUntil, daysOverdue };
}

/** "2027-02-28" -> "28/02/2027" */
export function formatDateKey(dateKey: string): string {
  const [year, month, day] = dateKey.split("-");
  return `${day}/${month}/${year}`;
}

/**
 * Chave Pix pra receber a assinatura das vans e WhatsApp de suporte.
 * A chave Pix fica em env var (BILLING_PIX_KEY na Vercel) pra não deixar
 * dado pessoal fixo no código; o WhatsApp usa o mesmo da landing se
 * BILLING_WHATSAPP_NUMBER não estiver configurada.
 */
export const SUPPORT_WHATSAPP_NUMBER = "5561985818667";

export function getBillingContact() {
  return {
    pixKey: process.env.BILLING_PIX_KEY || null,
    whatsappNumber:
      process.env.BILLING_WHATSAPP_NUMBER || SUPPORT_WHATSAPP_NUMBER,
  };
}

export function whatsappLink(number: string, text: string): string {
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

/**
 * O bloqueio de van vencida só vale quando o admin da plataforma liga a
 * chave "Bloquear vans vencidas" no painel (platform_settings, migration
 * 0017). Desligada, a van vencida só vê o aviso no topo e segue usando o
 * app — dá pra cobrar com calma antes de começar a bloquear.
 */
export type SubscriptionGateInput = {
  subscriptionAccessUntil?: string | null;
  subscriptionEnforced?: boolean;
};

/** true quando o app deve trocar o conteúdo pela tela de renovação. */
export function isSubscriptionBlocked(
  state: SubscriptionState,
  enforced: boolean | undefined,
): state is Extract<SubscriptionState, { status: "vencida" }> {
  return Boolean(enforced) && state.status === "vencida";
}

/**
 * true quando a van passou da carência E o bloqueio está ligado: as
 * Server Actions do motorista recusam qualquer escrita. O banco faz a
 * mesma checagem (migration 0017), e GRACE_DAYS aqui precisa bater com
 * os 7 dias de lá. Admin impersonando não tem a data no contexto, então
 * nunca é bloqueado.
 */
export function subscriptionBlocksWrites(context: SubscriptionGateInput): boolean {
  return isSubscriptionBlocked(
    getSubscriptionState(context.subscriptionAccessUntil),
    context.subscriptionEnforced,
  );
}
