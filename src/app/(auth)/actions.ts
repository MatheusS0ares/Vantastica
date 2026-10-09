"use server";

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import {
  getUserContext,
  IMPERSONATION_COOKIE,
} from "@/lib/supabase/user-context";

function readField(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

// O Supabase retorna o erro cru do GoTrue/fetch (ex.: "fetch failed" quando
// o servidor não consegue alcançar o Supabase) — isso não diz nada pro
// motorista. Traduz os casos mais comuns antes de mostrar na tela.
function friendlyAuthError(message: string): string {
  const normalized = message.toLowerCase();

  if (normalized.includes("invalid login credentials")) {
    return "E-mail ou senha incorretos.";
  }
  if (normalized.includes("email not confirmed")) {
    return "Confirme seu e-mail antes de entrar.";
  }
  if (normalized.includes("user already registered")) {
    return "Já existe uma conta com esse e-mail.";
  }
  if (
    normalized.includes("fetch failed") ||
    normalized.includes("network") ||
    normalized.includes("timeout") ||
    normalized.includes("econnrefused") ||
    normalized.includes("enotfound")
  ) {
    return "Não conseguimos conectar ao servidor agora. Tente novamente em instantes.";
  }

  return message;
}

export async function signIn(formData: FormData) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    redirect(
      `/login?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  const context = await getUserContext();
  if (context.role === "motorista") redirect("/motorista");
  if (context.role === "responsavel") redirect("/responsavel");
  if (context.role === "admin") redirect("/admin");

  redirect(
    `/login?error=${encodeURIComponent(
      "Conta sem organização ou vínculo com aluno. Fale com quem te convidou.",
    )}`,
  );
}

export async function signUpMotorista(formData: FormData) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");
  const orgName = readField(formData, "orgName");
  const phone = readField(formData, "phone") || null;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // Se a confirmação de e-mail estiver ligada, ainda não teremos
      // sessão pra chamar create_organization agora — guardamos aqui
      // pra getUserContext completar o cadastro no primeiro login.
      data: { pending_org_name: orgName, pending_org_phone: phone },
    },
  });

  if (error) {
    redirect(
      `/cadastro?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  if (!data.session) {
    redirect(
      `/login?notice=${encodeURIComponent(
        "Verifique seu e-mail para confirmar a conta antes de entrar.",
      )}`,
    );
  }

  const { error: rpcError } = await supabase.rpc("create_organization", {
    org_name: orgName,
    org_phone: phone,
  });

  if (rpcError) {
    redirect(
      `/cadastro?error=${encodeURIComponent(friendlyAuthError(rpcError.message))}`,
    );
  }

  redirect("/motorista");
}

async function claimInviteOrRedirect(token: string) {
  const supabase = await createClient();
  const { data: claimed, error } = await supabase.rpc(
    "claim_guardian_invite",
    { token },
  );

  if (error || !claimed) {
    redirect(
      `/convite/${token}?error=${encodeURIComponent(
        "Convite inválido ou já utilizado.",
      )}`,
    );
  }

  redirect("/responsavel");
}

export async function signUpResponsavel(token: string, formData: FormData) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({ email, password });

  if (error) {
    redirect(
      `/convite/${token}?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  if (!data.session) {
    redirect(
      `/login?notice=${encodeURIComponent(
        "Verifique seu e-mail para confirmar a conta e depois volte no link do convite para vincular.",
      )}`,
    );
  }

  await claimInviteOrRedirect(token);
}

export async function signInResponsavel(token: string, formData: FormData) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    redirect(
      `/convite/${token}?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  await claimInviteOrRedirect(token);
}

async function claimOrganizationInviteOrRedirect(token: string) {
  const supabase = await createClient();
  const { data: organizationId, error } = await supabase.rpc(
    "claim_organization_invite",
    { token },
  );

  if (error || !organizationId) {
    redirect(
      `/convite-motorista/${token}?error=${encodeURIComponent(
        "Convite inválido ou já utilizado.",
      )}`,
    );
  }

  redirect("/motorista");
}

export async function signUpMotoristaInvite(
  token: string,
  formData: FormData,
) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({ email, password });

  if (error) {
    redirect(
      `/convite-motorista/${token}?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  if (!data.session) {
    redirect(
      `/login?notice=${encodeURIComponent(
        "Verifique seu e-mail para confirmar a conta e depois volte no link do convite para vincular.",
      )}`,
    );
  }

  await claimOrganizationInviteOrRedirect(token);
}

export async function signInMotoristaInvite(
  token: string,
  formData: FormData,
) {
  const email = readField(formData, "email");
  const password = readField(formData, "password");

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    redirect(
      `/convite-motorista/${token}?error=${encodeURIComponent(friendlyAuthError(error.message))}`,
    );
  }

  await claimOrganizationInviteOrRedirect(token);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();

  const cookieStore = await cookies();
  cookieStore.delete(IMPERSONATION_COOKIE);

  redirect("/login");
}
