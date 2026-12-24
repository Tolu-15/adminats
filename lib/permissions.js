import { supabaseAdmin } from './supabaseAdmin';
import { getUserRole } from './roles';

const SUPER_ADMIN_ROLE = 'superadmin';

export function isSuperAdmin(user) {
  return getUserRole(user) === SUPER_ADMIN_ROLE;
}

export function getModuleForRequest(request) {
  const path = new URL(request.url).pathname.toLowerCase();
  if (path.includes('/admin/access') || path.includes('/admin/users') || path.includes('/admin/roles')) return 'user_management';
  if (path.includes('/admin/audit')) return 'audit_logs';
  if (path.includes('/admin/trash') || path.includes('/restore')) return 'trash';
  if (path.includes('/membership')) return 'membership';
  if (path.includes('/proclaimers')) return 'proclaimers';
  if (path.includes('/mit')) return 'mit';
  if (path.includes('/batches')) return 'batches';
  if (path.includes('/students') || path.includes('/search') || path.includes('/upload-image')) return 'students';
  return 'dashboard';
}

export function getActionForRequest(request) {
  const method = request.method.toUpperCase();
  const path = new URL(request.url).pathname.toLowerCase();
  if (path.includes('/admin/access') && method !== 'GET' && method !== 'HEAD') return 'manage';
  if (path.includes('/export')) return 'export';
  if (path.includes('/restore') || path.includes('/import')) return 'manage';
  if (path.includes('/admin/trash') && method !== 'GET') return 'manage';
  if (path.includes('/grades') && method === 'POST') return 'edit';
  if (method === 'GET' || method === 'HEAD') return 'view';
  if (method === 'POST') return 'create';
  if (method === 'PATCH' || method === 'PUT') return 'edit';
  if (method === 'DELETE') return 'delete';
  return 'view';
}

export async function isUserActive(userId) {
  const { data, error } = await supabaseAdmin
    .from('ats_user_access')
    .select('is_active')
    .eq('user_id', userId)
    .maybeSingle();
  // Missing migration/row is treated as active for backward compatibility;
  // newly provisioned accounts always receive an explicit access row.
  if (error && !['PGRST205', '42P01'].includes(error.code)) {
    throw new Error('Unable to verify account status.');
  }
  return data?.is_active !== false;
}

export async function userHasPermission(user, moduleKey, actionKey) {
  if (isSuperAdmin(user)) return true;

  const { data: assignments, error: assignmentError } = await supabaseAdmin
    .from('ats_user_roles')
    .select('role_id')
    .eq('user_id', user.id);
  if (assignmentError) {
    if (['PGRST205', '42P01'].includes(assignmentError.code)) return getUserRole(user) === 'admin';
    throw new Error('Unable to verify user permissions.');
  }
  const roleIds = (assignments || []).map(row => row.role_id);
  let roleAllowed = false;

  if (roleIds.length) {
    const { data: rolePermissionRows, error } = await supabaseAdmin
      .from('ats_role_permissions')
      .select('permission:ats_permissions!inner(module_key,action_key)')
      .in('role_id', roleIds);
    if (error) throw new Error('Unable to load role permissions.');
    roleAllowed = (rolePermissionRows || []).some(row =>
      row.permission?.module_key === moduleKey && row.permission?.action_key === actionKey
    );
  } else {
    // Existing administrators retain their current access until a role is assigned.
    roleAllowed = getUserRole(user) === 'admin';
  }

  const { data: permission } = await supabaseAdmin
    .from('ats_permissions')
    .select('id')
    .eq('module_key', moduleKey)
    .eq('action_key', actionKey)
    .maybeSingle();

  if (!permission) return roleAllowed;
  const { data: override, error: overrideError } = await supabaseAdmin
    .from('ats_user_permission_overrides')
    .select('effect')
    .eq('user_id', user.id)
    .eq('permission_id', permission.id)
    .maybeSingle();
  if (overrideError) throw new Error('Unable to verify individual permission.');
  if (override?.effect === 'deny') return false;
  if (override?.effect === 'allow') return true;
  return roleAllowed;
}

export async function requirePermission(user, request) {
  if (isSuperAdmin(user)) return true;
  if (new URL(request.url).pathname.endsWith('/admin/permissions')) return true;
  const moduleKey = getModuleForRequest(request);
  const actionKey = getActionForRequest(request);
  return userHasPermission(user, moduleKey, actionKey);
}
