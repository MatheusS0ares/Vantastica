"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { parseBRLToCents } from "@/lib/currency";
import { createClient } from "@/lib/supabase/server";
import { IMPERSONATION_COOKIE } from "@/lib/supabase/user-context";

// Re-verifica direto no banco em vez de confiar em getUserContext(): uma
// ação que concede acesso a qualquer organização não pode depender de um
// resultado cacheado — sempre confirma que quem está chamando é mesmo um
// admin da plataforma nesse exato momento.
async function requirePlatformAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const { data: adminRow } = await supabase
    .from("platform_admins")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!adminRow) redirect("/login");
}

export async function impersonateOrganization(organizationId: string) {
  await requirePlatformAdmin();

  const cookieStore = await cookies();
  cookieStore.set(IMPERSONATION_COOKIE, organizationId, {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    path: "/",
  });

  redirect("/motorista");
}

export async function stopImpersonating() {
  await requirePlatformAdmin();

  const cookieStore = await cookies();
  cookieStore.delete(IMPERSONATION_COOKIE);

  redirect("/admin");
}

const PLANS = ["teste", "fundador", "mensal", "anual", "cortesia"] as const;

/**
 * Registra pagamento / muda o plano de uma van. É o único jeito de
 * escrever em organization_subscriptions (RLS só deixa o admin da
 * plataforma — ver migration 0016).
 */
export async function updateSubscription(
  organizationId: string,
  formData: FormData,
) {
  await requirePlatformAdmin();

  const plan = String(formData.get("plan") ?? "");
  const paidUntil = String(formData.get("paid_until") ?? "").trim();
  const priceRaw = String(formData.get("monthly_price") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!PLANS.includes(plan as (typeof PLANS)[number])) {
    redirect(`/admin?error=${encodeURIComponent("Plano inválido.")}`);
  }

  if (paidUntil && !/^\d{4}-\d{2}-\d{2}$/.test(paidUntil)) {
    redirect(`/admin?error=${encodeURIComponent("Data de pagamento inválida.")}`);
  }

  const monthlyPriceCents = priceRaw ? parseBRLToCents(priceRaw) : null;

  const supabase = await createClient();
  const { error } = await supabase.from("organization_subscriptions").upsert({
    organization_id: organizationId,
    plan,
    paid_until: paidUntil || null,
    monthly_price_cents: monthlyPriceCents,
    notes: notes || null,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    redirect(`/admin?error=${encodeURIComponent(error.message)}`);
  }

  revalidatePath("/admin");
  redirect(`/admin?success=${encodeURIComponent("Assinatura atualizada.")}`);
}

/**
 * Liga ou desliga o bloqueio de van vencida para todas as vans. Com a
 * chave desligada (padrão), a van vencida só vê o aviso no topo; ligada,
 * o app do motorista e o banco (migration 0017) recusam escrita depois
 * dos 7 dias de carência.
 */
export async function setSubscriptionEnforcement(enabled: boolean) {
  await requirePlatformAdmin();

  const supabase = await createClient();
  const { error } = await supabase
    .from("platform_settings")
    .update({ subscription_enforced: enabled, updated_at: new Date().toISOString() })
    .eq("id", true);

  if (error) {
    redirect(`/admin?error=${encodeURIComponent(error.message)}`);
  }

  revalidatePath("/admin");
  revalidatePath("/motorista", "layout");
  redirect(
    `/admin?success=${encodeURIComponent(
      enabled ? "Bloqueio de vans vencidas ligado." : "Bloqueio de vans vencidas desligado.",
    )}`,
  );
}
