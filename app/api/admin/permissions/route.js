import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabaseAdmin';
import { requireAdmin } from '../../../../lib/requireAdmin';
import { getUserRole } from '../../../../lib/roles';

export async function GET(request) {
  const user = await requireAdmin(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (getUserRole(user) === 'superadmin') return NextResponse.json({ superadmin: true, permissions: [] });

  const { data: assignments, error: assignmentError } = await supabaseAdmin
    .from('ats_user_roles').select('role_id').eq('user_id', user.id);
  if (assignmentError) return NextResponse.json({ error: assignmentError.message }, { status: 500 });

  const roleIds = (assignments || []).map(row => row.role_id);
  const roleResult = roleIds.length
    ? await supabaseAdmin.from('ats_role_permissions').select('permission:ats_permissions!inner(module_key,action_key)').in('role_id', roleIds)
    : { data: [], error: null };
  if (roleResult.error) return NextResponse.json({ error: roleResult.error.message }, { status: 500 });

  const { data: overrides, error: overrideError } = await supabaseAdmin
    .from('ats_user_permission_overrides')
    .select('effect,permission:ats_permissions!inner(module_key,action_key)')
    .eq('user_id', user.id);
  if (overrideError) return NextResponse.json({ error: overrideError.message }, { status: 500 });

  const effective = new Map();
  (roleResult.data || []).forEach(row => effective.set(`${row.permission.module_key}:${row.permission.action_key}`, true));
  (overrides || []).forEach(row => effective.set(`${row.permission.module_key}:${row.permission.action_key}`, row.effect === 'allow'));
  return NextResponse.json({
    superadmin: false,
    permissions: [...effective.entries()].filter(([, allowed]) => allowed).map(([key]) => key),
  });
}
