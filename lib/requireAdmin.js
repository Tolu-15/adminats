import { supabaseAdmin } from './supabaseAdmin';
import { isUserActive, requirePermission } from './permissions';

/**
 * Validates a Supabase access token and enforces account status plus the
 * request-specific permission before returning the authenticated user.
 */
export async function requireAdmin(request) {
  let token = null;
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) token = authHeader.slice(7).trim();

  if (!token && request.cookies && typeof request.cookies.get === 'function') {
    token = request.cookies.get('sb-access-token')?.value || null;
  }
  if (!token) {
    const cookieHeader = request.headers.get('cookie') || '';
    const match = cookieHeader.match(/(?:^|;\\s*)sb-access-token=([^;]+)/);
    if (match) token = decodeURIComponent(match[1]);
  }
  if (!token && request.url) {
    try {
      const url = new URL(request.url);
      token = url.searchParams.get('token') || url.searchParams.get('auth');
    } catch { /* Ignore malformed URL. */ }
  }
  if (!token) return null;

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;

  try {
    if (!(await isUserActive(data.user.id))) return null;
    if (!(await requirePermission(data.user, request))) return null;
  } catch (permissionError) {
    console.error('[Auth] Permission check failed:', permissionError.message);
    return null; // Fail closed if the access-control system cannot be verified.
  }
  return data.user;
}
