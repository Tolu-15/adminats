const WRITE_ROLES = ['admin', 'superadmin'];

/**
 * Only trusted app_metadata may define the legacy platform role.
 * user_metadata is editable by the signed-in user and must never grant privilege.
 */
export function getUserRole(user) {
  if (!user) return 'viewer';
  if (user.email === 'viewer@ats.com') return 'viewer';
  return user.app_metadata?.role || 'viewer';
}

export function canWrite(user) {
  // Dynamic permissions are enforced centrally by requireAdmin. This preserves
  // compatibility with existing route handlers that still call canWrite().
  return WRITE_ROLES.includes(getUserRole(user));
}
