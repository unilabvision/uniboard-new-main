import { NextRequest, NextResponse } from 'next/server';
import { requireInfluencerUser } from '@/app/lib/influencer/access';

export async function GET(request: NextRequest) {
  try {
    const resource = request.nextUrl.searchParams.get('resource');
    const capability = resource === 'campaigns' ? 'campaigns' : resource === 'analytics' ? 'analytics' : resource === 'home' ? 'home' : 'sales';
    const access = await requireInfluencerUser(capability);
    if (access.error || !access.supabase || !access.userId) {
      return NextResponse.json({ error: access.error || 'Unauthorized' }, { status: access.status });
    }

    const { data: codes, error: codesError } = await access.supabase
      .from('discount_codes')
      .select('id, code, discount_amount, discount_type, valid_until, applicable_courses, is_used, used_by, used_at, influencer_id, campaign_id, commission, created_at, max_usage, usage_count')
      .eq('influencer_id', access.userId)
      .eq('is_referral', false)
      .order('created_at', { ascending: false });
    if (codesError) throw codesError;

    const { data: campaigns, error: campaignsError } = await access.supabase
      .from('campaigns')
      .select('id, name, description, target_audience, start_date, end_date, status, influencer_id, created_at')
      .eq('influencer_id', access.userId)
      .order('created_at', { ascending: false });
    if (campaignsError) throw campaignsError;

    if (resource === 'campaigns') {
      const campaignById = new Map((campaigns || []).map(campaign => [campaign.id, campaign]));
      return NextResponse.json({
        campaigns: campaigns || [],
        codes: (codes || []).map(code => ({
          ...code,
          is_one_time: Number(code.max_usage) === 1,
          campaign: code.campaign_id ? campaignById.get(code.campaign_id) || null : null,
        })),
      });
    }

    const codeStrings = (codes || []).map(code => String(code.code || '').trim()).filter(Boolean);
    const ownedCodes = new Set(codeStrings.map(code => code.toLowerCase()));
    let orders: Record<string, unknown>[] = [];
    for (let i = 0; i < codeStrings.length; i += 40) {
      const chunk = codeStrings.slice(i, i + 40);
      const safeCodes = chunk.filter(code => /^[A-Za-z0-9_-]+$/.test(code));
      for (let offset = 0; ; offset += 1000) {
        let query = access.supabase
          .from('orders')
          .select('id, orderid, courseid, useremail, coursename, amount, status, created_at, enrolled, discountcode, discountamount')
          .eq('enrolled', true)
          .order('created_at', { ascending: false })
          .range(offset, offset + 999);
        query = safeCodes.length === chunk.length
          ? query.or(safeCodes.map(code => `discountcode.ilike.${code}`).join(','))
          : query.in('discountcode', chunk);
        const { data, error } = await query;
        if (error) throw error;
        orders = orders.concat((data || []).filter(order =>
          ownedCodes.has(String(order.discountcode || '').trim().toLowerCase())
        ));
        if (!data || data.length < 1000) break;
      }
    }
    orders.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return NextResponse.json({ codes: codes || [], campaigns: campaigns || [], orders });
  } catch (error) {
    console.error('Influencer data error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Data could not be loaded' }, { status: 500 });
  }
}
