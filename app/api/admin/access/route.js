import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { supabaseAdmin } from '../../../../lib/supabaseAdmin';
import { requireAdmin } from '../../../../lib/requireAdmin';
import { getUserRole } from '../../../../lib/roles';
import { userHasPermission } from '../../../../lib/permissions';
import { logAdminAction } from '../../../../lib/auditLog';

async function requireAccessManager(request, action = 'manage') {
  const user = await requireAdmin(request);
  if (!user) return { response: NextResponse.json({ error: 'Unauthorized or insufficient access.' }, { status: 403 }) };
  if (getUserRole(user) !== 'superadmin') {
    try {
      const allowed = await userHasPermission(user, 'user_management', action);
      if (!allowed) return { response: NextResponse.json({ error: 'You do not have permission to manage ATS users and roles.' }, { status: 403 }) };
    } catch {
      return { response: NextResponse.json({ error: 'Unable to verify user-management permissions.' }, { status: 403 }) };
    }
  }
  return { user };
}

function validPermissionPairs(value) {
  return Array.isArray(value) && value.every(item =>
    item && typeof item.module_key === 'string' && typeof item.action_key === 'string'
  );
}

export async function GET(request) {
  const auth = await requireAccessManager(request, 'view');
  if (auth.response) return auth.response;

  try {
    const [{ data: roles, error: rolesError }, { data: permissions, error: permissionsError }, usersResult] = await Promise.all([
      supabaseAdmin.from('ats_roles').select('id,name,description,is_system,created_at').order('name'),
      supabaseAdmin.from('ats_permissions').select('id,module_key,action_key,label').order('module_key').order('action_key'),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);
    if (rolesError) throw rolesError;
    if (permissionsError) throw permissionsError;
    if (usersResult.error) throw usersResult.error;

    const userIds = (usersResult.data.users || []).map(user => user.id);
    const [assignmentsResult, accessResult, overridesResult, departmentsResult, rolePermissionsResult] = await Promise.all([
      userIds.length ? supabaseAdmin.from('ats_user_roles').select('user_id,role_id,assigned_at') .in('user_id', userIds) : { data: [] },
      userIds.length ? supabaseAdmin.from('ats_user_access').select('user_id,is_active,department_scope').in('user_id', userIds) : { data: [] },
      userIds.length ? supabaseAdmin.from('ats_user_permission_overrides').select('user_id,permission_id,effect').in('user_id', userIds) : { data: [] },
      userIds.length ? supabaseAdmin.from('ats_user_departments').select('user_id,department').in('user_id', userIds) : { data: [] },
      roles?.length ? supabaseAdmin.from('ats_role_permissions').select('role_id,permission_id') : { data: [] },
    ]);
    for (const result of [assignmentsResult, accessResult, overridesResult, departmentsResult, rolePermissionsResult]) {
      if (result.error) throw result.error;
    }

    const roleMap = new Map((roles || []).map(role => [role.id, role]));
    const permissionMap = new Map((permissions || []).map(permission => [permission.id, permission]));
    const users = (usersResult.data.users || []).map(user => ({
      id: user.id,
      email: user.email,
      full_name: user.user_metadata?.full_name || user.user_metadata?.name || '',
      created_at: user.created_at,
      last_sign_in_at: user.last_sign_in_at,
      role: (assignmentsResult.data || []).filter(row => row.user_id === user.id).map(row => roleMap.get(row.role_id)).filter(Boolean)[0] || null,
      is_active: (accessResult.data || []).find(row => row.user_id === user.id)?.is_active !== false,
      department_scope: (accessResult.data || []).find(row => row.user_id === user.id)?.department_scope || 'all',
      departments: (departmentsResult.data || []).filter(row => row.user_id === user.id).map(row => row.department),
      overrides: (overridesResult.data || []).filter(row => row.user_id === user.id).map(row => ({ ...row, permission: permissionMap.get(row.permission_id) || null })),
    }));

    const rolePermissions = (rolePermissionsResult.data || []).map(row => ({
      role_id: row.role_id,
      permission: permissionMap.get(row.permission_id) || null,
    })).filter(row => row.permission);

    return NextResponse.json({ users, roles, permissions, rolePermissions });
  } catch (error) {
    console.error('[ATS Access] GET failed:', error);
    return NextResponse.json({ error: error.message || 'Could not load access settings.' }, { status: 500 });
  }
}

export async function POST(request) {
  const auth = await requireAccessManager(request, 'manage');
  if (auth.response) return auth.response;
  const actor = auth.user;
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 }); }

  try {
    if (body.action === 'create_role') {
      const name = String(body.name || '').trim();
      const description = String(body.description || '').trim();
      if (!name) return NextResponse.json({ error: 'Role name is required.' }, { status: 400 });
      if (!validPermissionPairs(body.permissions || [])) return NextResponse.json({ error: 'Invalid permissions.' }, { status: 400 });
      const { data: role, error } = await supabaseAdmin.from('ats_roles').insert({ name, description, created_by: actor.id }).select().single();
      if (error) throw error;
      if (body.permissions?.length) {
        const keys = body.permissions;
        const { data: available, error: permissionError } = await supabaseAdmin.from('ats_permissions').select('id,module_key,action_key');
        if (permissionError) throw permissionError;
        const rows = available.filter(p => keys.some(k => k.module_key === p.module_key && k.action_key === p.action_key)).map(p => ({ role_id: role.id, permission_id: p.id }));
        if (rows.length) {
          const { error: insertError } = await supabaseAdmin.from('ats_role_permissions').insert(rows);
          if (insertError) throw insertError;
        }
      }
      await logAdminAction({ action: 'ROLE_CREATE', entityType: 'ats_role', entityId: role.id, actor, details: { name } });
      return NextResponse.json({ role }, { status: 201 });
    }

    if (body.action === 'create_user') {
      const email = String(body.email || '').trim().toLowerCase();
      const fullName = String(body.full_name || '').trim();
      const roleId = String(body.role_id || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'A valid email is required.' }, { status: 400 });
      if (!roleId) return NextResponse.json({ error: 'Choose a role for this user.' }, { status: 400 });
      const { data: role, error: roleError } = await supabaseAdmin.from('ats_roles').select('id').eq('id', roleId).single();
      if (roleError || !role) return NextResponse.json({ error: 'Selected role does not exist.' }, { status: 400 });

      // Provision directly with a generated temporary password; no email provider is required.
      const temporaryPassword = randomBytes(18).toString('base64url');
      const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email,
        password: temporaryPassword,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
      if (createError) throw createError;
      const newUser = created.user;
      if (!newUser) throw new Error('Supabase did not return the created user.');
      const { error: metadataError } = await supabaseAdmin.auth.admin.updateUserById(newUser.id, {
        app_metadata: { ...(newUser.app_metadata || {}), role: 'admin', must_change_password: true },
      });
      if (metadataError) {
        await supabaseAdmin.auth.admin.deleteUser(newUser.id);
        throw metadataError;
      }

      const [accessInsert, roleInsert] = await Promise.all([
        supabaseAdmin.from('ats_user_access').insert({ user_id: newUser.id, is_active: true, created_by: actor.id }),
        supabaseAdmin.from('ats_user_roles').insert({ user_id: newUser.id, role_id: roleId, assigned_by: actor.id }),
      ]);
      if (accessInsert.error || roleInsert.error) {
        await supabaseAdmin.auth.admin.deleteUser(newUser.id);
        throw accessInsert.error || roleInsert.error;
      }
      await logAdminAction({ action: 'USER_INVITED', entityType: 'auth_user', entityId: newUser.id, actor, details: { email, role_id: roleId } });
      return NextResponse.json({ user: { id: newUser.id, email, full_name: fullName }, temporary_password: temporaryPassword }, { status: 201 });
    }

    return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
  } catch (error) {
    console.error('[ATS Access] POST failed:', error);
    return NextResponse.json({ error: error.message || 'Could not complete operation.' }, { status: 500 });
  }
}

export async function PATCH(request) {
  const auth = await requireAccessManager(request, 'manage');
  if (auth.response) return auth.response;
  const actor = auth.user;
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 }); }

  try {
    if (body.action === 'update_role') {
      if (!body.role_id || !String(body.name || '').trim() || !validPermissionPairs(body.permissions || [])) {
        return NextResponse.json({ error: 'Role name and valid permissions are required.' }, { status: 400 });
      }
      const { data: role, error: roleError } = await supabaseAdmin.from('ats_roles').select('id,is_system').eq('id', body.role_id).single();
      if (roleError || !role) return NextResponse.json({ error: 'Role not found.' }, { status: 404 });
      const update = { description: String(body.description || '').trim(), updated_at: new Date().toISOString() };
      if (!role.is_system) update.name = String(body.name).trim();
      const { error: updateError } = await supabaseAdmin.from('ats_roles').update(update).eq('id', body.role_id);
      if (updateError) throw updateError;
      const { error: clearError } = await supabaseAdmin.from('ats_role_permissions').delete().eq('role_id', body.role_id);
      if (clearError) throw clearError;
      const { data: available, error: availableError } = await supabaseAdmin.from('ats_permissions').select('id,module_key,action_key');
      if (availableError) throw availableError;
      const rows = available.filter(permission => body.permissions.some(item => item.module_key === permission.module_key && item.action_key === permission.action_key))
        .map(permission => ({ role_id: body.role_id, permission_id: permission.id }));
      if (rows.length) {
        const { error: insertError } = await supabaseAdmin.from('ats_role_permissions').insert(rows);
        if (insertError) throw insertError;
      }
      await logAdminAction({ action: 'ROLE_UPDATED', entityType: 'ats_role', entityId: body.role_id, actor, details: { name: update.name || 'Full Access', permission_count: rows.length } });
      return NextResponse.json({ success: true });
    }

    if (body.action === 'assign_role') {
      if (!body.user_id || !body.role_id) return NextResponse.json({ error: 'User and role are required.' }, { status: 400 });
      if (body.user_id === actor.id) return NextResponse.json({ error: 'You cannot change your own role.' }, { status: 400 });
      const { data: targetRole, error: targetRoleError } = await supabaseAdmin.from('ats_roles').select('id').eq('id', body.role_id).maybeSingle();
      if (targetRoleError || !targetRole) throw targetRoleError || new Error('Role not found.');
      const { error: addError } = await supabaseAdmin.from('ats_user_roles').upsert({ user_id: body.user_id, role_id: body.role_id, assigned_by: actor.id });
      if (addError) throw addError;
      const { error: removeError } = await supabaseAdmin.from('ats_user_roles').delete().eq('user_id', body.user_id).neq('role_id', body.role_id);
      if (removeError) throw removeError;
      await logAdminAction({ action: 'USER_ROLE_CHANGED', entityType: 'auth_user', entityId: body.user_id, actor, details: { role_id: body.role_id } });
      return NextResponse.json({ success: true });
    }

    if (body.action === 'set_active') {
      if (!body.user_id || body.user_id === actor.id || typeof body.is_active !== 'boolean') return NextResponse.json({ error: 'Invalid account status change.' }, { status: 400 });
      const { error } = await supabaseAdmin.from('ats_user_access').upsert({ user_id: body.user_id, is_active: body.is_active, updated_at: new Date().toISOString() });
      if (error) throw error;
      await logAdminAction({ action: body.is_active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', entityType: 'auth_user', entityId: body.user_id, actor });
      return NextResponse.json({ success: true });
    }

    if (body.action === 'set_overrides') {
      if (!body.user_id || !Array.isArray(body.overrides) || body.user_id === actor.id) return NextResponse.json({ error: 'Invalid permission override request.' }, { status: 400 });
      const { error: clearError } = await supabaseAdmin.from('ats_user_permission_overrides').delete().eq('user_id', body.user_id);
      if (clearError) throw clearError;
      const { data: permissions, error: permissionError } = await supabaseAdmin.from('ats_permissions').select('id,module_key,action_key');
      if (permissionError) throw permissionError;
      const rows = body.overrides.filter(item => ['allow','deny'].includes(item.effect)).map(item => {
        const permission = permissions.find(p => p.module_key === item.module_key && p.action_key === item.action_key);
        return permission ? { user_id: body.user_id, permission_id: permission.id, effect: item.effect, updated_by: actor.id } : null;
      }).filter(Boolean);
      if (rows.length) {
        const { error } = await supabaseAdmin.from('ats_user_permission_overrides').insert(rows);
        if (error) throw error;
      }
      await logAdminAction({ action: 'USER_PERMISSION_OVERRIDES_CHANGED', entityType: 'auth_user', entityId: body.user_id, actor, details: { count: rows.length } });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
  } catch (error) {
    console.error('[ATS Access] PATCH failed:', error);
    return NextResponse.json({ error: error.message || 'Could not update access.' }, { status: 500 });
  }
}

export async function DELETE(request) {
  const auth = await requireAccessManager(request, 'manage');
  if (auth.response) return auth.response;
  const actor = auth.user;
  const { searchParams } = new URL(request.url);
  const roleId = searchParams.get('role_id');
  if (!roleId) return NextResponse.json({ error: 'Role ID is required.' }, { status: 400 });

  const { data: role, error: roleError } = await supabaseAdmin.from('ats_roles').select('id,name,is_system').eq('id', roleId).single();
  if (roleError || !role) return NextResponse.json({ error: 'Role not found.' }, { status: 404 });
  if (role.is_system) return NextResponse.json({ error: 'System roles cannot be deleted.' }, { status: 400 });
  const { count, error: countError } = await supabaseAdmin.from('ats_user_roles').select('*', { count: 'exact', head: true }).eq('role_id', roleId);
  if (countError) return NextResponse.json({ error: countError.message }, { status: 500 });
  if (count) return NextResponse.json({ error: 'Reassign users before deleting this role.' }, { status: 409 });
  const { error } = await supabaseAdmin.from('ats_roles').delete().eq('id', roleId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await logAdminAction({ action: 'ROLE_DELETE', entityType: 'ats_role', entityId: roleId, actor, details: { name: role.name } });
  return NextResponse.json({ success: true });
}
