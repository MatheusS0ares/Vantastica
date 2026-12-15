"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserContext } from "@/lib/supabase/user-context";
import { subscriptionBlocksWrites } from "@/lib/subscription";
import { uploadStudentPhoto, deleteStudentPhoto } from "@/lib/supabase/storage";
import { createOrFindGuardianAccount } from "@/lib/supabase/admin";
import { notifyGuardianOfNewAccount } from "@/lib/notifications";
import { SHIFTS, isShift, type Shift } from "@/lib/shifts";

function readField(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

export async function createStudent(formData: FormData) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const fullName = readField(formData, "fullName");
  const schoolName = readField(formData, "schoolName") || null;
  const className = readField(formData, "className") || null;
  const pickupAddress = readField(formData, "pickupAddress") || null;
  const dropoffAddress = readField(formData, "dropoffAddress") || null;
  const medicalNotes = readField(formData, "medicalNotes") || null;
  const photoFile = formData.get("photo") as File | null;

  const supabase = await createClient();

  // O path da foto inclui o student_id (pra RLS restringir por aluno),
  // então o aluno precisa existir primeiro; a foto é anexada logo em
  // seguida, sem bloquear o cadastro se o upload falhar.
  const { data, error } = await supabase
    .from("students")
    .insert({
      organization_id: context.organizationId,
      full_name: fullName,
      school_name: schoolName,
      class_name: className,
      pickup_address: pickupAddress,
      dropoff_address: dropoffAddress,
      medical_notes: medicalNotes,
    })
    .select("id")
    .single();

  if (error) {
    redirect(`/motorista/alunos/novo?error=${encodeURIComponent(error.message)}`);
  }

  if (photoFile && photoFile.size > 0) {
    const photoUrl = await uploadStudentPhoto(
      supabase,
      context.organizationId,
      data.id,
      photoFile,
    );
    if (photoUrl) {
      await supabase.from("students").update({ photo_url: photoUrl }).eq("id", data.id);
    }
  }

  redirect(`/motorista/alunos/${data.id}`);
}

export async function updateStudentInfo(
  studentId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const fullName = readField(formData, "fullName");
  const schoolName = readField(formData, "schoolName") || null;
  const className = readField(formData, "className") || null;
  const pickupAddress = readField(formData, "pickupAddress") || null;
  const dropoffAddress = readField(formData, "dropoffAddress") || null;
  const medicalNotes = readField(formData, "medicalNotes") || null;

  const supabase = await createClient();

  const { error } = await supabase
    .from("students")
    .update({
      full_name: fullName,
      school_name: schoolName,
      class_name: className,
      pickup_address: pickupAddress,
      dropoff_address: dropoffAddress,
      medical_notes: medicalNotes,
    })
    .eq("id", studentId);

  if (error) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(error.message)}`,
    );
  }

  revalidatePath(`/motorista/alunos/${studentId}`);
  revalidatePath("/motorista/alunos");
  revalidatePath("/motorista/rota");
}

/**
 * Cria o acesso de um responsável que ainda está "Pendente" (cadastrado
 * antes dessa versão, no fluxo antigo de link de convite, ou que nunca
 * chegou a confirmar o e-mail). Mesma lógica de addGuardianToStudent,
 * só que pra um guardian que já existe.
 */
export async function activateGuardianAccount(
  studentId: string,
  guardianId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const email = readField(formData, "email");
  const password = readField(formData, "password");

  if (!email) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent("Informe o e-mail do responsável.")}`,
    );
  }

  if (password.length < 6) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent("A senha inicial precisa ter pelo menos 6 caracteres.")}`,
    );
  }

  const account = await createOrFindGuardianAccount(email, password);
  if ("error" in account) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(account.error)}`,
    );
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("guardians")
    .update({ email, user_id: account.userId })
    .eq("id", guardianId);

  if (error) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(error.message)}`,
    );
  }

  if (account.isNew) {
    const organizationId = context.organizationId;
    const organizationName = context.organizationName ?? "VanTástica";
    const organizationLogoUrl = context.organizationLogoUrl;

    // Não trava o clique do motorista esperando o Resend responder — o
    // acesso já foi criado acima, o e-mail é só um aviso extra.
    after(async () => {
      const [{ data: student }, { data: organization }] = await Promise.all([
        supabase
          .from("students")
          .select("full_name")
          .eq("id", studentId)
          .maybeSingle(),
        supabase
          .from("organizations")
          .select("van_photo_url")
          .eq("id", organizationId)
          .maybeSingle(),
      ]);

      await notifyGuardianOfNewAccount({
        studentName: student?.full_name ?? "seu filho(a)",
        organizationName,
        organizationLogoUrl,
        vanPhotoUrl: organization?.van_photo_url,
        loginEmail: email,
        password,
      });
    });
  }

  revalidatePath(`/motorista/alunos/${studentId}`);

  const successMessage = account.isNew
    ? `Acesso criado! Senha inicial: ${password} — mandamos também por e-mail, mas repasse por garantia caso não chegue.`
    : "Acesso vinculado! Esse e-mail já tinha conta (outro filho vinculado) — ele acessa com a senha de sempre.";

  redirect(
    `/motorista/alunos/${studentId}?success=${encodeURIComponent(successMessage)}`,
  );
}

export async function updateGuardian(
  studentId: string,
  guardianId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const fullName = readField(formData, "fullName");
  const phone = readField(formData, "phone") || null;
  const relationship = readField(formData, "relationship") || null;
  const isPrimaryContact = formData.get("isPrimaryContact") === "on";
  const canPickUp = formData.get("canPickUp") === "on";

  const supabase = await createClient();

  const { error: guardianError } = await supabase
    .from("guardians")
    .update({ full_name: fullName, phone })
    .eq("id", guardianId);

  if (guardianError) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(guardianError.message)}`,
    );
  }

  const { error: linkError } = await supabase
    .from("student_guardians")
    .update({
      relationship,
      is_primary_contact: isPrimaryContact,
      can_pick_up: canPickUp,
    })
    .eq("student_id", studentId)
    .eq("guardian_id", guardianId);

  if (linkError) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(linkError.message)}`,
    );
  }

  revalidatePath(`/motorista/alunos/${studentId}`);
}

export async function updateStudentPhoto(
  studentId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const photoFile = formData.get("photo") as File | null;
  if (!photoFile || photoFile.size === 0) return;

  const supabase = await createClient();

  const { data: existing } = await supabase
    .from("students")
    .select("photo_url")
    .eq("id", studentId)
    .maybeSingle();

  const newPath = await uploadStudentPhoto(
    supabase,
    context.organizationId,
    studentId,
    photoFile,
  );

  if (!newPath) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent("Não foi possível enviar a foto.")}`,
    );
  }

  const { error } = await supabase
    .from("students")
    .update({ photo_url: newPath })
    .eq("id", studentId);

  if (error) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(error.message)}`,
    );
  }

  // Só remove a antiga depois que a nova já está salva — evita ficar
  // sem nenhuma foto se algo falhar no meio do caminho.
  await deleteStudentPhoto(supabase, existing?.photo_url ?? null);

  revalidatePath(`/motorista/alunos/${studentId}`);
}

export async function updateStudentShifts(
  studentId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const supabase = await createClient();

  for (const shift of SHIFTS) {
    const expectedPickupTime =
      readField(formData, `${shift}_pickup`) || null;
    const expectedDropoffTime =
      readField(formData, `${shift}_dropoff`) || null;

    if (!expectedPickupTime && !expectedDropoffTime) {
      // Nenhum horário informado pra esse turno: o aluno não anda nele,
      // então removemos o registro em vez de guardar uma linha vazia.
      await supabase
        .from("student_shifts")
        .delete()
        .eq("student_id", studentId)
        .eq("shift", shift);
      continue;
    }

    const { error } = await supabase.from("student_shifts").upsert(
      {
        student_id: studentId,
        shift,
        expected_pickup_time: expectedPickupTime,
        expected_dropoff_time: expectedDropoffTime,
      },
      { onConflict: "student_id,shift" },
    );

    if (error) {
      redirect(
        `/motorista/alunos/${studentId}?error=${encodeURIComponent(error.message)}`,
      );
    }
  }

  revalidatePath(`/motorista/alunos/${studentId}`);
  revalidatePath(`/motorista/alunos/${studentId}/historico`);
  revalidatePath("/motorista/rota");
}

export async function bulkUpdateShiftForStudents(
  shift: Shift,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  if (!isShift(shift)) redirect("/motorista/alunos/turnos");

  const supabase = await createClient();
  const studentIds = formData.getAll("studentId").map(String);

  let savedCount = 0;
  for (const studentId of studentIds) {
    const pickup = readField(formData, `pickup_${studentId}`) || null;
    const dropoff = readField(formData, `dropoff_${studentId}`) || null;

    if (!pickup && !dropoff) continue;

    const { error } = await supabase.from("student_shifts").upsert(
      {
        student_id: studentId,
        shift,
        expected_pickup_time: pickup,
        expected_dropoff_time: dropoff,
      },
      { onConflict: "student_id,shift" },
    );

    if (!error) savedCount += 1;
  }

  revalidatePath("/motorista/alunos/turnos");
  revalidatePath("/motorista/rota");

  const message =
    savedCount > 0
      ? `${savedCount} aluno${savedCount === 1 ? "" : "s"} configurado${savedCount === 1 ? "" : "s"} pro turno.`
      : "Nenhum horário preenchido.";

  redirect(
    `/motorista/alunos/turnos?turno=${shift}&success=${encodeURIComponent(message)}`,
  );
}

export async function createIncident(studentId: string, formData: FormData) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const title = readField(formData, "title");
  const description = readField(formData, "description") || null;

  const supabase = await createClient();
  const { error } = await supabase.from("incidents").insert({
    organization_id: context.organizationId,
    student_id: studentId,
    title,
    description,
    created_by: context.userId,
  });

  if (error) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(error.message)}`,
    );
  }

  revalidatePath(`/motorista/alunos/${studentId}`);
}

export async function addGuardianToStudent(
  studentId: string,
  formData: FormData,
) {
  const context = await getUserContext();
  if (context.role !== "motorista") redirect("/login");
  if (subscriptionBlocksWrites(context.subscriptionAccessUntil)) redirect("/motorista");

  const fullName = readField(formData, "fullName");
  const email = readField(formData, "email");
  const password = readField(formData, "password");
  const phone = readField(formData, "phone") || null;
  const relationship = readField(formData, "relationship") || null;
  const isPrimaryContact = formData.get("isPrimaryContact") === "on";
  const canPickUp = formData.get("canPickUp") === "on";

  if (!email) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent("Informe o e-mail do responsável.")}`,
    );
  }

  if (password.length < 6) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent("A senha inicial precisa ter pelo menos 6 caracteres.")}`,
    );
  }

  // Cria a conta de login do responsável já com a senha que o motorista
  // escolheu, em vez do link de convite por e-mail (que dependia da
  // confirmação de e-mail do Supabase e travava pra parte dos pais). Se
  // o e-mail já tiver conta (outro filho do mesmo responsável),
  // reaproveita sem mexer na senha.
  const account = await createOrFindGuardianAccount(email, password);
  if ("error" in account) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(account.error)}`,
    );
  }

  const supabase = await createClient();

  const { data: guardian, error: guardianError } = await supabase
    .from("guardians")
    .insert({ full_name: fullName, phone, email, user_id: account.userId })
    .select("id")
    .single();

  if (guardianError) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(guardianError.message)}`,
    );
  }

  const { error: linkError } = await supabase.from("student_guardians").insert({
    student_id: studentId,
    guardian_id: guardian.id,
    relationship,
    is_primary_contact: isPrimaryContact,
    can_pick_up: canPickUp,
  });

  if (linkError) {
    redirect(
      `/motorista/alunos/${studentId}?error=${encodeURIComponent(linkError.message)}`,
    );
  }

  if (account.isNew) {
    const organizationId = context.organizationId;
    const organizationName = context.organizationName ?? "VanTástica";
    const organizationLogoUrl = context.organizationLogoUrl;

    // Não trava o clique do motorista esperando o Resend responder — o
    // acesso já foi criado acima, o e-mail é só um aviso extra.
    after(async () => {
      const [{ data: student }, { data: organization }] = await Promise.all([
        supabase
          .from("students")
          .select("full_name")
          .eq("id", studentId)
          .maybeSingle(),
        supabase
          .from("organizations")
          .select("van_photo_url")
          .eq("id", organizationId)
          .maybeSingle(),
      ]);

      await notifyGuardianOfNewAccount({
        studentName: student?.full_name ?? fullName,
        organizationName,
        organizationLogoUrl,
        vanPhotoUrl: organization?.van_photo_url,
        loginEmail: email,
        password,
      });
    });
  }

  revalidatePath(`/motorista/alunos/${studentId}`);

  const successMessage = account.isNew
    ? `Responsável cadastrado! Senha inicial: ${password} — mandamos também por e-mail, mas repasse por garantia caso não chegue.`
    : "Responsável cadastrado! Esse e-mail já tinha conta (outro filho vinculado) — ele acessa com a senha de sempre.";

  redirect(
    `/motorista/alunos/${studentId}?success=${encodeURIComponent(successMessage)}`,
  );
}
