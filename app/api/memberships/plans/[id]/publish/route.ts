import { NextResponse } from 'next/server';
import {
  requireMembershipsCapability,
  validateMembershipBenefitResources,
  validateMembershipBenefitsPayload,
} from '@/app/api/memberships/_helpers';
import { getLmsServiceSupabase } from '@/app/api/lms/_helpers';
import type { MembershipBenefit } from '@/app/lib/memberships/types';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const access = await requireMembershipsCapability('publish');
  if (access.error || !access.supabase || !access.userId) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const { id } = await params;
  const { data: plan, error: lookupError } = await access.supabase
    .from('myuni_membership_plans')
    .select(`
      id, status,
      myuni_membership_plan_benefits(
        id, plan_id, resource_type, access_scope, resource_id,
        capability, label_tr, label_en, sort_order
      )
    `)
    .eq('id', id)
    .maybeSingle();

  if (lookupError) return NextResponse.json({ error: lookupError.message }, { status: 500 });
  if (!plan) return NextResponse.json({ error: 'Membership plan not found' }, { status: 404 });
  if (plan.status !== 'draft') {
    return NextResponse.json({ error: 'Only draft plans can be published' }, { status: 409 });
  }

  const benefits = (plan.myuni_membership_plan_benefits ?? []) as MembershipBenefit[];
  const payloadError = validateMembershipBenefitsPayload(benefits);
  if (payloadError || benefits.length === 0) {
    return NextResponse.json(
      { error: payloadError || 'A plan must include at least one benefit' },
      { status: 400 }
    );
  }
  try {
    const resourceError = await validateMembershipBenefitResources(benefits, {
      identity: access.supabase,
      learning: getLmsServiceSupabase(),
    });
    if (resourceError) return NextResponse.json({ error: resourceError }, { status: 400 });
  } catch (error) {
    console.error('[memberships] publish resource validation failed', error);
    return NextResponse.json({ error: 'Membership resources could not be validated' }, { status: 500 });
  }

  const { data, error } = await access.supabase.rpc('myuni_membership_publish_plan', {
    p_plan_id: id,
    p_actor_user_id: access.userId,
  });

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ plan: data });
}
