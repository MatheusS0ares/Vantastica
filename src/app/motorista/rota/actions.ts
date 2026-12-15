"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserContext } from "@/lib/supabase/user-context";
import { subscriptionBlocksWrites } from "@/lib/subscription";
import { getVehicleLocation } from "@/lib/supabase/location";
import { notifyGuardiansOfCheckin } from "@/lib/notifications";
import type { Shift } from "@/lib/shifts";

type CheckinEvent = "embarque" | "entrega" | "ausente";

const LOCATION_LIVE_WINDOW_MS = 5 * 60 * 1000;

export async function recordCheckin(
  studentId: string,
  shift: Shift,
  eventType: CheckinEvent,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const supabase = await createClient();
  const occurredAt = new Date();

  const { error } = await supabase.from("checkins").insert({
    student_id: studentId,
    shift,
    event_type: eventType,
    recorded_by: context.userId,
    occurred_at: occurredAt.toISOString(),
  });

  if (error) {
    redirect(
      `/motorista/rota?turno=${shift}&error=${encodeURIComponent(error.message)}`,
    );
  }

  // Pergunta opcional de ocorrência dentro do próprio modal de
  // embarque/desembarque — evita depender do motorista lembrar de ir no
  // dossiê registrar algo que aconteceu bem na hora da coleta/entrega.
  const occurrence = String(formData.get("occurrence") ?? "").trim();
  if (occurrence) {
    await supabase.from("incidents").insert({
      organization_id: context.organizationId,
      student_id: studentId,
      title: occurrence,
      created_by: context.userId,
    });
  }

  const organizationId = context.organizationId;

  // Tudo que monta o e-mail (mais uma chamada de rede externa pro
  // Resend) roda DEPOIS da resposta já ter voltado pro motorista — o
  // check-in em si já foi salvo acima; esperar o e-mail sair só deixava
  // o botão mais lento sem nenhum ganho real (falha de envio já era
  // silenciosa mesmo).
  after(async () => {
    const [{ data: student }, { data: organization }, location] =
      await Promise.all([
        supabase
          .from("students")
          .select("full_name")
          .eq("id", studentId)
          .maybeSingle(),
        supabase
          .from("organizations")
          .select("name, logo_url, van_photo_url")
          .eq("id", organizationId)
          .maybeSingle(),
        getVehicleLocation(supabase, organizationId),
      ]);

    if (!student) return;

    const { data: guardianLinks } = await supabase
      .from("student_guardians")
      .select("guardians(email)")
      .eq("student_id", studentId);

    const guardianEmails = (guardianLinks ?? [])
      .map(
        (link) =>
          (link.guardians as unknown as { email: string | null } | null)
            ?.email,
      )
      .filter((email): email is string => Boolean(email));

    const isLocationLive = Boolean(
      location &&
        Date.now() - new Date(location.updatedAt).getTime() <
          LOCATION_LIVE_WINDOW_MS,
    );

    await notifyGuardiansOfCheckin({
      studentName: student.full_name,
      eventType,
      occurredAt,
      guardianEmails,
      organizationName: organization?.name ?? "VanTástica",
      organizationLogoUrl: organization?.logo_url,
      vanPhotoUrl: organization?.van_photo_url,
      occurrenceText: occurrence || null,
      isLocationLive,
    });
  });

  revalidatePath("/motorista/rota");
  if (occurrence) {
    revalidatePath(`/motorista/alunos/${studentId}`);
  }
}

/**
 * Chamada repetidamente pelo navegador do motorista (via
 * navigator.geolocation.watchPosition) enquanto ele compartilha
 * localização — nunca redireciona em caso de erro, já que isso
 * quebraria a chamada silenciosa feita em segundo plano pelo cliente.
 */
export async function updateVehicleLocation(
  latitude: number,
  longitude: number,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") return;
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) return;

  const supabase = await createClient();
  await supabase.from("vehicle_locations").upsert(
    {
      organization_id: context.organizationId,
      latitude,
      longitude,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );
}

type SequenceRow = {
  student_id: string;
  sequence_order: number | null;
  students: { full_name: string; organization_id: string } | null;
};

/**
 * Reordena a sequência de paradas de um turno. Recarrega todas as linhas
 * do turno pra normalizar a ordem atual (nulls por último, desempate por
 * nome) antes de trocar o aluno de posição — assim a primeira reordenação
 * de um turno sem sequence_order nenhum já parte de uma ordem previsível.
 */
export async function moveStudentInShift(
  shift: Shift,
  studentId: string,
  direction: "up" | "down",
) {
  const context = await getUserContext();
  if (context.role !== "motorista") return;
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) return;

  const supabase = await createClient();

  const { data: rowsRaw } = await supabase
    .from("student_shifts")
    .select("student_id, sequence_order, students!inner(full_name, organization_id)")
    .eq("shift", shift)
    .eq("students.organization_id", context.organizationId);

  const rows = (rowsRaw ?? []) as unknown as SequenceRow[];

  const ordered = [...rows].sort((a, b) => {
    if (a.sequence_order !== null && b.sequence_order !== null) {
      return a.sequence_order - b.sequence_order;
    }
    if (a.sequence_order !== null) return -1;
    if (b.sequence_order !== null) return 1;
    return (a.students?.full_name ?? "").localeCompare(b.students?.full_name ?? "");
  });

  const index = ordered.findIndex((r) => r.student_id === studentId);
  if (index === -1) return;

  const swapWith = direction === "up" ? index - 1 : index + 1;
  if (swapWith < 0 || swapWith >= ordered.length) return;

  [ordered[index], ordered[swapWith]] = [ordered[swapWith], ordered[index]];

  await Promise.all(
    ordered.map((row, position) =>
      supabase
        .from("student_shifts")
        .update({ sequence_order: position + 1 })
        .eq("student_id", row.student_id)
        .eq("shift", shift),
    ),
  );

  revalidatePath("/motorista/rota");
}
