-- Assinatura de cada van (organização) no VanTástica.
--
-- Até aqui qualquer van usava o sistema de graça pra sempre: não existia
-- plano, teste grátis nem data de vencimento. Esta migration cria a
-- assinatura em uma tabela SEPARADA de organizations de propósito — a
-- policy "org members can update" deixa o dono editar a própria
-- organização (nome, placa, foto...), e se os campos de cobrança
-- morassem lá ele conseguiria se dar "pago até 2099" pelo próprio
-- client. Aqui só o admin da plataforma escreve; o motorista só lê.
--
-- Regra de acesso (calculada no app, ver src/lib/subscription.ts):
--   acesso_ate = maior entre trial_ends_at e paid_until
--   - até acesso_ate ........... ativa
--   - até 7 dias depois ........ em carência (aviso no topo, app normal)
--   - depois disso ............. vencida (tela de renovação no lugar do app)
--
-- O app do responsável NÃO é bloqueado — os pais não têm culpa do
-- atraso do motorista, e o aviso de embarque é justamente o que segura o
-- motorista no produto.

create table organization_subscriptions (
  organization_id uuid primary key references organizations (id) on delete cascade,
  -- teste: período grátis inicial
  -- fundador: piloto, preço travado
  -- mensal / anual: planos normais
  -- cortesia: liberado sem cobrança (parceiro, demonstração)
  plan text not null default 'teste'
    check (plan in ('teste', 'fundador', 'mensal', 'anual', 'cortesia')),
  trial_ends_at date not null default (current_date + 30),
  paid_until date,
  -- Valor combinado com essa van, pra lembrar na hora de cobrar. Null =
  -- preço de tabela.
  monthly_price_cents int check (monthly_price_cents is null or monthly_price_cents >= 0),
  notes text,
  updated_at timestamptz not null default now()
);

alter table organization_subscriptions enable row level security;

-- is_org_member() já aceita o admin da plataforma (migration 0011).
create policy "org members view own subscription" on organization_subscriptions
  for select using (is_org_member(organization_id));

-- Nenhuma policy de escrita pra motorista: só o admin da plataforma.
create policy "platform admin manages subscriptions" on organization_subscriptions
  for all using (is_platform_admin()) with check (is_platform_admin());

-- Toda organização nova ganha a assinatura de teste (30 dias) na hora
-- em que é criada — vale pro cadastro normal (create_organization) e
-- pra qualquer outro caminho que insira em organizations.
create function create_subscription_for_new_organization()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into organization_subscriptions (organization_id)
  values (new.id)
  on conflict (organization_id) do nothing;
  return new;
end;
$$;

create trigger organizations_create_subscription
  after insert on organizations
  for each row execute function create_subscription_for_new_organization();

-- Vans que já existem hoje entram no piloto: grátis até o fim de
-- fevereiro de 2027 (primeiro mês de aula), pra ninguém ser bloqueado
-- de surpresa quando esta migration rodar. Ajuste a data aqui antes de
-- rodar, se quiser outra.
insert into organization_subscriptions (organization_id, plan, trial_ends_at)
select id, 'fundador', date '2027-02-28'
from organizations
on conflict (organization_id) do nothing;

-- ---------------------------------------------------------------------
-- get_user_context() passa a trazer até quando a van tem acesso, pra o
-- layout do motorista decidir aviso/bloqueio sem uma consulta extra em
-- toda navegação (mesmo motivo das migrations 0014 e 0015).
--
-- Postgres não deixa trocar as colunas de retorno via CREATE OR
-- REPLACE — precisa derrubar antes. O código novo funciona com a
-- função antiga também (sem a coluna, simplesmente não bloqueia), então
-- dá pra subir o deploy antes ou depois desta migration.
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
  subscription_access_until date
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
      as subscription_access_until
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
