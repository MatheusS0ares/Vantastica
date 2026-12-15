-- Fecha no banco o bloqueio da van vencida (migration 0016), com uma
-- chave liga/desliga no painel do admin.
--
-- O app já esconde as telas e as Server Actions recusam escrita quando
-- a assinatura passou da carência — mas a chave anon do Supabase é
-- pública (vai no navegador), então alguém com o próprio login de
-- motorista conseguiria chamar a API REST direto e continuar gravando
-- check-in, mensalidade etc. Estas policies RESTRICTIVE resolvem isso:
-- o Postgres exige que elas passem ALÉM das policies normais que já
-- existem, sem precisar mexer em nenhuma delas.
--
-- O bloqueio começa DESLIGADO. Enquanto platform_settings.subscription_enforced
-- for false, nenhuma van é bloqueada (nem aqui nem no app): a van
-- vencida só vê o aviso no topo. O admin liga em /admin, "Bloquear vans
-- vencidas", quando quiser começar a cobrar de verdade.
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

-- ---------------------------------------------------------------------
-- Configuração da plataforma: uma linha só (id = true).
-- ---------------------------------------------------------------------
create table platform_settings (
  id boolean primary key default true check (id),
  subscription_enforced boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into platform_settings (id) values (true);

alter table platform_settings enable row level security;

-- Não tem nada sensível aqui; qualquer usuário logado pode ler.
create policy "logged users view platform settings" on platform_settings
  for select to authenticated using (true);

create policy "platform admin updates platform settings" on platform_settings
  for update using (is_platform_admin()) with check (is_platform_admin());

create function subscription_enforcement_on()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(
    (select subscription_enforced from platform_settings where id),
    false
  );
$$;

grant execute on function subscription_enforcement_on() to authenticated;

create function org_subscription_allows_writes(org_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select
    is_platform_admin()
    -- Chave do admin desligada: ninguém é bloqueado.
    or not subscription_enforcement_on()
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

-- ---------------------------------------------------------------------
-- get_user_context() passa a trazer também se o bloqueio está ligado,
-- pra o layout do motorista e as Server Actions decidirem sem consulta
-- extra. Mesmo esquema das migrations 0014 a 0016: derruba e recria.
-- O código novo funciona com a função da 0016 (sem a coluna, o bloqueio
-- fica desligado).
-- ---------------------------------------------------------------------

drop function if exists get_user_context();

create function get_user_context()
returns table (
  is_admin boolean,
  organization_id uuid,
  organization_name text,
  organization_logo_url text,
  organization_van_photo_url text,
  guardian_id uuid,
  guardian_van_photo_url text,
  subscription_access_until date,
  subscription_enforced boolean
)
language sql
security definer
stable
set search_path = public
as $$
  select
    exists (
      select 1 from platform_admins where user_id = u.uid
    ) as is_admin,
    om.organization_id,
    org.name as organization_name,
    org.logo_url as organization_logo_url,
    org.van_photo_url as organization_van_photo_url,
    g.id as guardian_id,
    gv.van_photo_url as guardian_van_photo_url,
    greatest(sub.trial_ends_at, coalesce(sub.paid_until, sub.trial_ends_at))
      as subscription_access_until,
    subscription_enforcement_on() as subscription_enforced
  from (select auth.uid() as uid) u
  left join lateral (
    select organization_id
    from organization_members
    where user_id = u.uid
    order by created_at asc
    limit 1
  ) om on true
  left join organizations org on org.id = om.organization_id
  left join organization_subscriptions sub on sub.organization_id = om.organization_id
  left join lateral (
    select id from guardians where user_id = u.uid limit 1
  ) g on true
  left join lateral (
    select og.van_photo_url
    from student_guardians sg
    join students s on s.id = sg.student_id
    join organizations og on og.id = s.organization_id
    where sg.guardian_id = g.id
    limit 1
  ) gv on true;
$$;

grant execute on function get_user_context() to authenticated;
