const WRITE_ROLES = ['admin', 'superadmin'];

/**
 * Resolves a Supabase user's role.
 * app_metadata is preferred because it is service-role controlled.
 * user_metadata remains a legacy fallback so existing ATS administrators
 * are not unexpectedly locked out during the RBAC rollout.
 */
export function getUserRole(user) {
  if (!user) return 'viewer';
  if (user.email === 'viewer@ats.com') return 'viewer';
  return user.app_metadata?.role || user.user_metadata?.role || 'viewer';
}

export function canWrite(user) {
  // Dynamic permissions are enforced centrally by requireAdmin. This preserves
  // compatibility with existing route handlers that still call canWrite().
  return WRITE_ROLES.includes(getUserRole(user));
}
