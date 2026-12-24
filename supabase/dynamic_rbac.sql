-- ATS dynamic role and permission management.
-- Apply this migration in the Supabase SQL Editor before deploying the RBAC application code.
begin;

create table if not exists public.ats_roles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  is_system boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ats_roles_name_unique on public.ats_roles (lower(name));

create table if not exists public.ats_permissions (
  id uuid primary key default gen_random_uuid(),
  module_key text not null,
  action_key text not null,
  label text not null,
  created_at timestamptz not null default now(),
  unique(module_key, action_key)
);

create table if not exists public.ats_role_permissions (
  role_id uuid not null references public.ats_roles(id) on delete cascade,
  permission_id uuid not null references public.ats_permissions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(role_id, permission_id)
);

create table if not exists public.ats_user_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role_id uuid not null references public.ats_roles(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  primary key(user_id, role_id)
);

create table if not exists public.ats_user_permission_overrides (
  user_id uuid not null references auth.users(id) on delete cascade,
  permission_id uuid not null references public.ats_permissions(id) on delete cascade,
  effect text not null check (effect in ('allow','deny')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key(user_id, permission_id)
);

create table if not exists public.ats_user_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  is_active boolean not null default true,
  department_scope text not null default 'all' check (department_scope in ('all','assigned')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ats_user_departments (
  user_id uuid not null references auth.users(id) on delete cascade,
  department text not null,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  primary key(user_id, department)
);

create index if not exists ats_user_roles_role_idx on public.ats_user_roles(role_id);
create index if not exists ats_user_departments_department_idx on public.ats_user_departments(department);

-- Seed the actual ATS module/action catalogue. Role names remain entirely user-defined.
insert into public.ats_permissions(module_key, action_key, label) values
('dashboard','view','View dashboard'),
('students','view','View students'), ('students','create','Create students'), ('students','edit','Edit students'), ('students','delete','Delete students'), ('students','approve','Approve student records'), ('students','export','Export students'),
('batches','view','View batches'), ('batches','create','Create batches'), ('batches','edit','Edit batches'), ('batches','delete','Delete batches'), ('batches','approve','Approve batch operations'), ('batches','manage','Manage batch registrations'),
('membership','view','View Membership records'), ('membership','edit','Edit Membership records'), ('membership','approve','Approve Membership records'), ('membership','export','Export Membership records'),
('mit','view','View MIT records'), ('mit','edit','Edit MIT records'), ('mit','approve','Approve MIT records'), ('mit','export','Export MIT records'),
('proclaimers','view','View Proclaimers records'), ('proclaimers','edit','Edit Proclaimers records'), ('proclaimers','approve','Approve Proclaimers records'), ('proclaimers','export','Export Proclaimers records'),
('reports','view','View reports'), ('reports','export','Export reports'),
('audit_logs','view','View audit logs'),
('trash','view','View trash'), ('trash','manage','Restore or permanently delete records'),
('user_management','view','View users and roles'), ('user_management','manage','Create users, roles and permissions')
on conflict (module_key, action_key) do update set label = excluded.label;

-- Preserve current admin accounts with a generic Full Access role. This is a migration
-- compatibility role, not a predefined staff position; Super Admins remain privileged.
insert into public.ats_roles(name, description, is_system)
values ('Full Access', 'Migration role for existing ATS administrators. Customize or replace its assignments after rollout.', true)
on conflict (lower(name)) do nothing;

insert into public.ats_role_permissions(role_id, permission_id)
select r.id, p.id
from public.ats_roles r cross join public.ats_permissions p
where lower(r.name) = lower('Full Access')
on conflict do nothing;

insert into public.ats_user_roles(user_id, role_id)
select u.id, r.id
from auth.users u
cross join public.ats_roles r
where lower(coalesce(u.raw_app_meta_data->>'role','')) = 'admin'
  and lower(r.name) = lower('Full Access')
on conflict do nothing;

insert into public.ats_user_access(user_id, is_active, created_at, updated_at)
select u.id, true, now(), now()
from auth.users u
on conflict (user_id) do nothing;

-- All access is mediated by trusted server routes using the service role.
alter table public.ats_roles enable row level security;
alter table public.ats_permissions enable row level security;
alter table public.ats_role_permissions enable row level security;
alter table public.ats_user_roles enable row level security;
alter table public.ats_user_permission_overrides enable row level security;
alter table public.ats_user_access enable row level security;
alter table public.ats_user_departments enable row level security;

revoke all on public.ats_roles, public.ats_permissions, public.ats_role_permissions,
  public.ats_user_roles, public.ats_user_permission_overrides, public.ats_user_access,
  public.ats_user_departments from anon, authenticated;
grant select, insert, update, delete on public.ats_roles, public.ats_permissions,
  public.ats_role_permissions, public.ats_user_roles, public.ats_user_permission_overrides,
  public.ats_user_access, public.ats_user_departments to service_role;

commit;
