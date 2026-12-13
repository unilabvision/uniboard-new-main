import { auth } from '@clerk/nextjs/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  MEMBERSHIPS_MODULE_KEY,
  type MembershipsCapability,
  hasMembershipsAccess,
} from '@/app/lib/memberships/permissions';
import {
  hasFeature,
  loadUserAccessRows,
  resolveMembershipFromRows,
} from '@/app/lib/moduleAccess/rbac';
import type { MembershipBenefit } from '@/app/lib/memberships/types';

const MAX_MEMBERSHIP_BENEFITS = 500;
const MAX_MEMBERSHIP_PAYLOAD_BYTES = 512 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getMembershipsSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_IDENTITY_URL;
  const key = process.env.SUPABASE_IDENTITY_SECRET_KEY;
  if (!url || !key) throw new Error('Database configuration missing');
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getModuleAccessSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_IDENTITY_URL;
  const key = process.env.SUPABASE_IDENTITY_SECRET_KEY;
  if (!url || !key) throw new Error('Identity database configuration missing');
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function requireMembershipsCapability(
  required: MembershipsCapability
) {
  const { userId } = await auth();
  if (!userId) {
    return { error: 'Unauthorized', status: 401 as const, userId: null, supabase: null };
  }

  const supabase = getMembershipsSupabase();
  try {
    const rows = await loadUserAccessRows(getModuleAccessSupabase(), userId);
    const access = resolveMembershipFromRows(rows, MEMBERSHIPS_MODULE_KEY);
    if (!hasMembershipsAccess(access.moduleKeys, access.isSuperAdmin)) {
      return { error: 'Forbidden', status: 403 as const, userId: null, supabase: null };
    }
    if (!hasFeature(access.membership, required, access.isSuperAdmin)) {
      return { error: 'Forbidden', status: 403 as const, userId: null, supabase: null };
    }
    return {
      error: null,
      status: 200 as const,
      userId,
      supabase,
      isSuperAdmin: access.isSuperAdmin,
      permissions: {
        canEdit: hasFeature(access.membership, 'edit', access.isSuperAdmin),
        canPublish: hasFeature(access.membership, 'publish', access.isSuperAdmin),
        canViewPasses: hasFeature(access.membership, 'passes', access.isSuperAdmin),
        canViewAudit: hasFeature(access.membership, 'audit', access.isSuperAdmin),
      },
    };
  } catch (error) {
    console.error('[memberships] access check failed', error);
    return { error: 'Access check failed', status: 500 as const, userId: null, supabase: null };
  }
}

export function validateMembershipPlanPayload(plan: Record<string, unknown>): string | null {
  const price = Number(plan.price);
  const durationMonths = Number(plan.duration_months);
  const code = typeof plan.code === 'string' ? plan.code.trim() : '';
  const nameTr = typeof plan.name_tr === 'string' ? plan.name_tr.trim() : '';
  const nameEn = typeof plan.name_en === 'string' ? plan.name_en.trim() : '';
  const descriptionTr = typeof plan.description_tr === 'string' ? plan.description_tr : '';
  const descriptionEn = typeof plan.description_en === 'string' ? plan.description_en : '';
  const familyCode = typeof plan.family_code === 'string' ? plan.family_code.trim() : '';
  const currency = typeof plan.currency === 'string' ? plan.currency.trim().toUpperCase() : '';
  const expectedCode = `MYUNI_${durationMonths}_${durationMonths === 1 ? 'MONTH' : 'MONTHS'}`;

  if (!Number.isFinite(price) || price < 0) return 'Price must be zero or greater';
  if (![1, 3, 6].includes(durationMonths)) return 'Duration must be 1, 3 or 6 months';
  if (familyCode !== 'MYUNI_ACCESS') return 'Membership family must be MYUNI_ACCESS';
  if (!/^[A-Z0-9_]+$/.test(code)) return 'Plan code is invalid';
  if (code !== expectedCode) return `Plan code must be ${expectedCode}`;
  if (currency !== 'TRY') return 'Membership currency must be TRY';
  if (!nameTr || nameTr.length > 160) return 'Turkish plan name is required and must be at most 160 characters';
  if (nameEn.length > 160) return 'English plan name must be at most 160 characters';
  if (descriptionTr.length > 2000 || descriptionEn.length > 2000) {
    return 'Plan descriptions must be at most 2000 characters';
  }
  return null;
}

export function validateMembershipBenefitsPayload(
  benefits: MembershipBenefit[]
): string | null {
  if (benefits.length > MAX_MEMBERSHIP_BENEFITS) {
    return `A plan can contain at most ${MAX_MEMBERSHIP_BENEFITS} benefits`;
  }

  const keys = new Set<string>();
  for (const benefit of benefits) {
    if (!['course', 'product', 'event'].includes(benefit.resource_type)) {
      return 'Benefit resource type is invalid';
    }
    if (!['catalog', 'specific'].includes(benefit.access_scope)) {
      return 'Benefit access scope is invalid';
    }
    const capabilityIsValid =
      (benefit.resource_type === 'course' && ['view', 'certificate'].includes(benefit.capability)) ||
      (benefit.resource_type === 'product' && benefit.capability === 'view') ||
      (benefit.resource_type === 'event' && benefit.capability === 'participate');
    if (!capabilityIsValid) return 'Benefit capability is invalid for its resource type';
    if (benefit.access_scope === 'catalog' && benefit.resource_id !== null) {
      return 'Catalog benefits cannot have a resource ID';
    }
    if (
      benefit.access_scope === 'specific' &&
      (typeof benefit.resource_id !== 'string' || !UUID_PATTERN.test(benefit.resource_id))
    ) {
      return 'Specific benefits require a valid resource ID';
    }
    if ((benefit.label_tr?.length ?? 0) > 200 || (benefit.label_en?.length ?? 0) > 200) {
      return 'Benefit labels must be at most 200 characters';
    }
    const key = [
      benefit.resource_type,
      benefit.access_scope,
      benefit.resource_id ?? '',
      benefit.capability,
    ].join(':');
    if (keys.has(key)) return 'Plan benefits must be unique';
    keys.add(key);
  }
  return null;
}

async function loadExistingResourceIds(
  client: SupabaseClient,
  table: 'myuni_courses' | 'myuni_products' | 'myuni_events',
  ids: string[]
): Promise<Set<string>> {
  const existing = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const chunk = ids.slice(offset, offset + 100);
    if (chunk.length === 0) continue;
    const { data, error } = await client.from(table).select('id').in('id', chunk);
    if (error) throw new Error(`${table} validation failed: ${error.message}`);
    for (const row of data ?? []) existing.add(String(row.id));
  }
  return existing;
}

export async function validateMembershipBenefitResources(
  benefits: MembershipBenefit[],
  clients: { identity: SupabaseClient; learning: SupabaseClient }
): Promise<string | null> {
  const idsByType = {
    course: new Set<string>(),
    product: new Set<string>(),
    event: new Set<string>(),
  };

  for (const benefit of benefits) {
    if (benefit.access_scope === 'specific' && benefit.resource_id) {
      idsByType[benefit.resource_type].add(benefit.resource_id);
    }
  }

  const courseIds = [...idsByType.course];
  const productIds = [...idsByType.product];
  const eventIds = [...idsByType.event];
  const [courses, products, events] = await Promise.all([
    loadExistingResourceIds(clients.learning, 'myuni_courses', courseIds),
    loadExistingResourceIds(clients.identity, 'myuni_products', productIds),
    loadExistingResourceIds(clients.learning, 'myuni_events', eventIds),
  ]);

  const missingCourse = courseIds.find((id) => !courses.has(id));
  if (missingCourse) return `Course does not exist: ${missingCourse}`;
  const missingProduct = productIds.find((id) => !products.has(id));
  if (missingProduct) return `Product does not exist: ${missingProduct}`;
  const missingEvent = eventIds.find((id) => !events.has(id));
  if (missingEvent) return `Event does not exist: ${missingEvent}`;
  return null;
}

export function isMembershipPayloadTooLarge(request: Request): boolean {
  const contentLength = Number(request.headers.get('content-length'));
  return Number.isFinite(contentLength) && contentLength > MAX_MEMBERSHIP_PAYLOAD_BYTES;
}
