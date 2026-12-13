import { loadUserAccessRows, resolveMembershipFromRows, hasFeature } from '@/app/lib/moduleAccess/rbac';
import {
  getIdentityAdminClient,
  getLearningAdminClient,
} from '@/app/lib/supabase/adminDatabases.server';

export async function requireAnalyticsAccess(userId: string) {
  const identity = getIdentityAdminClient();
  let rows: Awaited<ReturnType<typeof loadUserAccessRows>>;

  try {
    rows = await loadUserAccessRows(identity, userId);
  } catch (error) {
    return {
      ok: false as const,
      status: 500,
      error: error instanceof Error ? error.message : 'Error',
      identity,
      learning: null,
    };
  }

  const resolved = resolveMembershipFromRows(rows, 'analytics');
  const hasModule = resolved.isSuperAdmin || Boolean(resolved.membership);

  if (!hasModule) {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden',
      identity,
      learning: null,
    };
  }

  if (
    !hasFeature(resolved.membership, 'overview', resolved.isSuperAdmin) &&
    resolved.membership?.accessLevel != null
  ) {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden',
      identity,
      learning: null,
    };
  }

  return {
    ok: true as const,
    status: 200,
    error: null,
    identity,
    learning: getLearningAdminClient(),
  };
}
