import { createClient } from "@/lib/supabase/server";
import { ToastFromParams } from "@/components/ToastFromParams";
import { formatCentsAsBRL } from "@/lib/currency";
import {
  formatDateKey,
  getSubscriptionState,
  PLAN_LABELS,
  type SubscriptionState,
} from "@/lib/subscription";
import {
  impersonateOrganization,
  setSubscriptionEnforcement,
  updateSubscription,
} from "./actions";

type OrganizationRow = {
  id: string;
  name: string;
  phone: string | null;
  van_plate: string | null;
  van_model: string | null;
  created_at: string;
};

type SubscriptionRow = {
  organization_id: string;
  plan: string;
  trial_ends_at: string;
  paid_until: string | null;
  monthly_price_cents: number | null;
  notes: string | null;
};

const STATUS_BADGE: Record<SubscriptionState["status"], { label: string; className: string }> = {
  ativa: { label: "Ativa", className: "bg-mint/10 text-mint" },
  carencia: { label: "Em carência", className: "bg-amber/10 text-amber" },
  vencida: { label: "Vencida", className: "bg-coral/10 text-coral" },
  desconhecida: { label: "Sem assinatura", className: "bg-border text-muted" },
};

function accessUntil(sub: SubscriptionRow | undefined): string | null {
  if (!sub) return null;
  if (!sub.paid_until) return sub.trial_ends_at;
  return sub.paid_until > sub.trial_ends_at ? sub.paid_until : sub.trial_ends_at;
}

export default async function AdminPage() {
  const supabase = await createClient();

  const { data: orgsRaw } = await supabase
    .from("organizations")
    .select("id, name, phone, van_plate, van_model, created_at")
    .order("created_at", { ascending: false });

  const organizations = (orgsRaw ?? []) as OrganizationRow[];

  // Se a migration 0016 ainda não rodou, a tabela não existe: a consulta
  // falha e a lista só mostra "Sem assinatura", sem quebrar a página.
  const { data: subsRaw } = await supabase
    .from("organization_subscriptions")
    .select("organization_id, plan, trial_ends_at, paid_until, monthly_price_cents, notes");

  // Chave global "Bloquear vans vencidas" (migration 0017). Antes da
  // migration a tabela não existe: settingsReady fica false e o painel
  // explica que falta rodar a 0017, sem quebrar a página.
  const { data: settings, error: settingsError } = await supabase
    .from("platform_settings")
    .select("subscription_enforced")
    .maybeSingle<{ subscription_enforced: boolean }>();
  const settingsReady = !settingsError && settings != null;
  const enforced = settings?.subscription_enforced === true;

  const subsByOrg = new Map(
    ((subsRaw ?? []) as SubscriptionRow[]).map((sub) => [sub.organization_id, sub]),
  );

  const orgsWithCounts = await Promise.all(
    organizations.map(async (org) => {
      const [{ count: studentCount }, { count: driverCount }] =
        await Promise.all([
          supabase
            .from("students")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", org.id),
          supabase
            .from("organization_members")
            .select("user_id", { count: "exact", head: true })
            .eq("organization_id", org.id),
        ]);

      return {
        org,
        studentCount: studentCount ?? 0,
        driverCount: driverCount ?? 0,
        subscription: subsByOrg.get(org.id),
      };
    }),
  );

  return (
    <div className="flex flex-1 flex-col gap-6 px-5 py-6">
      <ToastFromParams />
      <h1 className="font-heading text-xl font-bold text-navy">
        Organizações
      </h1>

      <div className="flex flex-col gap-2 rounded-card bg-surface p-4 shadow-card">
        <div className="flex items-center justify-between gap-3">
          <span className="font-heading font-semibold text-navy">
            Bloquear vans vencidas
          </span>
          <span
            className={`rounded-pill px-3 py-0.5 text-xs font-semibold ${
              enforced ? "bg-coral/10 text-coral" : "bg-border text-muted"
            }`}
          >
            {enforced ? "Ligado" : "Desligado"}
          </span>
        </div>
        <span className="text-sm text-muted">
          {enforced
            ? "Van vencida há mais de 7 dias vê a tela de renovação e não consegue gravar nada. Os pais seguem com acesso normal."
            : "Van vencida só vê um aviso no topo e segue usando o app normalmente."}
        </span>
        {settingsReady ? (
          <form action={setSubscriptionEnforcement.bind(null, !enforced)}>
            <button
              type="submit"
              className={`w-full rounded-pill px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 ${
                enforced ? "bg-navy" : "bg-coral"
              }`}
            >
              {enforced ? "Desligar bloqueio" : "Ligar bloqueio"}
            </button>
          </form>
        ) : (
          <span className="text-xs text-muted">
            Disponível depois de rodar a migration 0017 no Supabase.
          </span>
        )}
      </div>

      {orgsWithCounts.length === 0 && (
        <p className="text-sm text-muted">Nenhuma organização cadastrada.</p>
      )}

      <div className="flex flex-col gap-3">
        {orgsWithCounts.map(({ org, studentCount, driverCount, subscription }) => {
          const until = accessUntil(subscription);
          const state = getSubscriptionState(until);
          const badge =
            state.status === "vencida" && !enforced
              ? { label: "Vencida (sem bloqueio)", className: STATUS_BADGE.vencida.className }
              : STATUS_BADGE[state.status];

          return (
          <div
            key={org.id}
            className="flex flex-col gap-2 rounded-card bg-surface p-4 shadow-card"
          >
            <div className="flex items-center justify-between">
              <span className="font-heading font-semibold text-navy">
                {org.name}
              </span>
              <span className="text-xs text-muted">
                {new Date(org.created_at).toLocaleDateString("pt-BR")}
              </span>
            </div>
            <span className="text-sm text-muted">
              {org.phone || "sem telefone"}
              {org.van_plate ? ` · Placa ${org.van_plate}` : ""}
              {org.van_model ? ` · ${org.van_model}` : ""}
            </span>
            <span className="text-sm text-text">
              {driverCount} motorista{driverCount === 1 ? "" : "s"} ·{" "}
              {studentCount} aluno{studentCount === 1 ? "" : "s"}
            </span>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className={`rounded-pill px-3 py-0.5 text-xs font-semibold ${badge.className}`}>
                {badge.label}
              </span>
              {subscription && (
                <span className="text-muted">
                  {PLAN_LABELS[subscription.plan] ?? subscription.plan}
                  {until ? ` · acesso até ${formatDateKey(until)}` : ""}
                  {subscription.monthly_price_cents != null
                    ? ` · ${formatCentsAsBRL(subscription.monthly_price_cents)}/mês`
                    : ""}
                </span>
              )}
            </div>
            {subscription?.notes && (
              <span className="text-xs text-muted">{subscription.notes}</span>
            )}
            {subscription && (
              <details className="rounded-card border border-border px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium text-navy">
                  Registrar pagamento / mudar plano
                </summary>
                <form
                  action={updateSubscription.bind(null, org.id)}
                  className="mt-3 flex flex-col gap-3 text-sm"
                >
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Plano</span>
                    <select
                      name="plan"
                      defaultValue={subscription.plan}
                      className="rounded-card border border-border bg-surface px-3 py-2"
                    >
                      {Object.entries(PLAN_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Pago até</span>
                    <input
                      type="date"
                      name="paid_until"
                      defaultValue={subscription.paid_until ?? ""}
                      className="rounded-card border border-border bg-surface px-3 py-2"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Valor combinado por mês (opcional)</span>
                    <input
                      type="text"
                      name="monthly_price"
                      inputMode="decimal"
                      placeholder="29,90"
                      defaultValue={
                        subscription.monthly_price_cents != null
                          ? (subscription.monthly_price_cents / 100).toFixed(2).replace(".", ",")
                          : ""
                      }
                      className="rounded-card border border-border bg-surface px-3 py-2"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Anotação (opcional)</span>
                    <input
                      type="text"
                      name="notes"
                      defaultValue={subscription.notes ?? ""}
                      className="rounded-card border border-border bg-surface px-3 py-2"
                    />
                  </label>
                  <button
                    type="submit"
                    className="rounded-pill bg-mint px-4 py-2 font-medium text-white transition hover:opacity-90"
                  >
                    Salvar assinatura
                  </button>
                </form>
              </details>
            )}
            <form action={impersonateOrganization.bind(null, org.id)}>
              <button
                type="submit"
                className="w-full rounded-pill bg-navy px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
              >
                Entrar como {org.name}
              </button>
            </form>
          </div>
          );
        })}
      </div>
    </div>
  );
}
