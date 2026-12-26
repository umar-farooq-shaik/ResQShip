export const ROLES = Object.freeze(['admin', 'ops_agent', 'viewer']);

/**
 * Verifies Supabase JWT via authClient.auth.getUser(token),
 * then loads the authoritative role from user_accounts via backend service_role DB.
 * Fails closed on any missing/invalid token or missing user_accounts row.
 */
export function createAuthMiddleware({ authClient, db }) {
  return async function requireAuth(req, res, next) {
    try {
      const authHeader = String(req.headers.authorization || '');
      if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'Missing Bearer authorization token.' },
        });
      }
      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'Empty Bearer authorization token.' },
        });
      }
      if (!authClient || !db) {
        return res.status(503).json({
          error: { code: 'AUTH_UNAVAILABLE', message: 'Authentication service not configured.' },
        });
      }

      const { data: authData, error: authErr } = await authClient.auth.getUser(token);
      if (authErr || !authData?.user?.id) {
        return res.status(401).json({
          error: { code: 'INVALID_TOKEN', message: 'Invalid or expired JWT token.' },
        });
      }

      const { data: account, error: accErr } = await db
        .from('user_accounts')
        .select('id, email, full_name, role')
        .eq('id', authData.user.id)
        .maybeSingle();

      if (accErr || !account || !ROLES.includes(account.role)) {
        return res.status(403).json({
          error: {
            code: 'USER_ACCOUNT_NOT_AUTHORIZED',
            message: 'User account is missing or has no valid role assigned.',
          },
        });
      }

      req.user = account;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Backend-enforced RBAC guard.
 */
export function requireRole(...allowedRoles) {
  return function roleGuard(req, res, next) {
    const role = req.user?.role;
    if (!role || !allowedRoles.includes(role)) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: `Requires one of roles: ${allowedRoles.join(', ')}.`,
        },
      });
    }
    return next();
  };
}
