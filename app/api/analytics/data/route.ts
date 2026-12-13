import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireAnalyticsAccess } from '@/app/api/analytics/_helpers';

const PAGE_SIZE = 1000;
const MAX_ROWS = 50_000;

async function fetchAllPages(
  client: SupabaseClient,
  table: string,
  columns: string,
  // Query builders differ by table; this helper only applies filters/order.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  configure?: (query: any) => any
) {
  const rows: Array<Record<string, unknown>> = [];

  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    let query = client
      .from(table)
      .select(columns)
      .range(from, from + PAGE_SIZE - 1);
    if (configure) query = configure(query);

    const { data, error } = await query;
    if (error) throw error;

    const page = (data || []) as unknown as Array<Record<string, unknown>>;
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  return rows;
}

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const access = await requireAnalyticsAccess(userId);
    if (!access.ok || !access.learning) {
      return NextResponse.json(
        { error: access.error },
        { status: access.status }
      );
    }

    const [orders, enrollments, coursesResult, tiersResult] = await Promise.all([
      fetchAllPages(
        access.identity,
        'orders',
        'id, orderid, courseid, coursename, amount, discountamount, discountcode, paymentmethod, status, created_at, updated_at, useremail, enrolled, custom_data',
        (query) =>
          query
            .or(
              'enrolled.eq.true,status.eq.completed,status.eq.payment_error,status.eq.payment_review,status.eq.processing,paymentmethod.eq.free_discount'
            )
            .order('created_at', { ascending: false })
      ),
      fetchAllPages(
        access.identity,
        'myuni_enrollments',
        'course_id, user_id, enrolled_at, progress_percentage, tier_id',
        (query) => query.eq('is_active', true)
      ),
      access.learning
        .from('myuni_courses')
        .select('id, title, is_active, price, original_price'),
      access.learning
        .from('myuni_course_tiers')
        .select('id, course_id, title, is_full_course, price, original_price'),
    ]);

    if (coursesResult.error) throw coursesResult.error;
    if (tiersResult.error) throw tiersResult.error;

    return NextResponse.json(
      {
        success: true,
        orders,
        enrollments,
        courses: coursesResult.data || [],
        tiers: tiersResult.data || [],
      },
      {
        headers: {
          'Cache-Control': 'private, no-store',
        },
      }
    );
  } catch (error) {
    console.error('GET /api/analytics/data:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
