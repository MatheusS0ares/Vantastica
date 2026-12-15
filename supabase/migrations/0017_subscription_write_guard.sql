-- Fecha no banco o bloqueio da van vencida (migration 0016).
--
-- O app já esconde as telas e as Server Actions recusam escrita quando
-- a assinatura passou da carência — mas a chave anon do Supabase é
-- pública (vai no navegador), então alguém com o próprio login de
-- motorista conseguiria chamar a API REST direto e continuar gravando
-- check-in, mensalidade etc. Estas policies RESTRICTIVE resolvem isso:
-- o Postgres exige que elas passem ALÉM das policies normais que já
-- existem, sem precisar mexer em nenhuma delas.
--
-- Só ESCRITA é bloqueada (insert/update/delete). Leitura continua
-- liberada: os dados são da van, e o app do responsável segue
-- funcionando normalmente.
--
-- Quem não é afetado:
--   - admin da plataforma (pra dar suporte);
--   - código do servidor que usa a service role (ela ignora RLS);
--   - funções "security definer" (ex.: foto do aluno enviada pelo
--     responsável), que rodam como dono das tabelas.
--
-- Os 7 dias de carência aqui precisam bater com GRACE_DAYS em
-- src/lib/subscription.ts.

create function org_subscription_allows_writes(org_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select
    is_platform_admin()
    -- Sem linha de assinatura (não deveria acontecer depois da 0016):
    -- libera, pra um erro de cadastro nunca travar uma van que paga.
    or not exists (
      select 1
      from organization_subscriptions s
      where s.organization_id = org_id
        and greatest(s.trial_ends_at, coalesce(s.paid_until, s.trial_ends_at)) + 7
            < (now() at time zone 'America/Sao_Paulo')::date
    );
$$;

create function student_subscription_allows_writes(sid uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select org_subscription_allows_writes(
    (select organization_id from students where id = sid)
  );
$$;

grant execute on function org_subscription_allows_writes(uuid) to authenticated;
grant execute on function student_subscription_allows_writes(uuid) to authenticated;

-- Uma policy restritiva por tabela e por tipo de escrita. Gerado num
-- loop só pra não repetir o mesmo bloco 30 vezes; a lista abaixo é a
-- lista completa de tabelas cobertas.
do $$
declare
  t record;
  check_expr text;
begin
  for t in
    select * from (values
      -- tabela, coluna que liga à van, função que checa
      ('students',               'organization_id', 'org'),
      ('routes',                 'organization_id', 'org'),
      ('invoices',               'organization_id', 'org'),
      ('incidents',              'organization_id', 'org'),
      ('school_calendar_events', 'organization_id', 'org'),
      ('organization_invites',   'organization_id', 'org'),
      ('vehicle_locations',      'organization_id', 'org'),
      ('route_stops',            'student_id',      'student'),
      ('checkins',               'student_id',      'student'),
      ('student_shifts',         'student_id',      'student'),
      ('student_guardians',      'student_id',      'student')
    ) as v(table_name, link_column, kind)
  loop
    check_expr := format(
      '%s_subscription_allows_writes(%I)', t.kind, t.link_column
    );

    execute format(
      'create policy "assinatura ativa para inserir" on %I as restrictive for insert with check (%s)',
      t.table_name, check_expr
    );
    execute format(
      'create policy "assinatura ativa para alterar" on %I as restrictive for update using (%s) with check (%s)',
      t.table_name, check_expr, check_expr
    );
    execute format(
      'create policy "assinatura ativa para excluir" on %I as restrictive for delete using (%s)',
      t.table_name, check_expr
    );
  end loop;
end;
$$;

-- organizations: só edição (nome, placa, foto, chave Pix). Criar
-- organização nova (cadastro) continua livre.
create policy "assinatura ativa para alterar" on organizations
  as restrictive for update
  using (org_subscription_allows_writes(id))
  with check (org_subscription_allows_writes(id));
