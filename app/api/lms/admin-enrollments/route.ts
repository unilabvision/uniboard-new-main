import { NextRequest, NextResponse } from 'next/server';
import { auth, clerkClient } from '@clerk/nextjs/server';
import { createClient } from '@supabase/supabase-js';
import { sendCourseEnrollmentEmail } from '@/app/_services/courseEnrollmentEmail';
import { createCourseEnrollmentToken } from '@/app/lib/lms/courseEnrollmentInvite';
import { resolveEnrollmentTierId } from '@/app/lib/lms/enrollmentTiers';
import {
  findSiteClerkUserByEmail,
  getMailSafeAppBaseUrl,
  getSiteClerkClient,
} from '@/app/lib/moduleAccess/helpers';
import { getMyuniPublicOrigin } from '@/app/lib/siteApplications/publicUrls';
import { loadUserAccessRows } from '@/app/lib/moduleAccess/rbac';

function getServiceSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_IDENTITY_URL;
  const key = process.env.SUPABASE_IDENTITY_SECRET_KEY;
  if (!url || !key) throw new Error('Database configuration missing');
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getLearningSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_LEARNING_URL;
  const key = process.env.SUPABASE_LEARNING_SECRET_KEY;
  if (!url || !key) throw new Error('Learning database configuration missing');
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function publicCourseUrl(locale: string, slug: string) {
  const path = locale === 'en' ? 'course' : 'kurs';
  return `${getMyuniPublicOrigin()}/${locale}/${path}/${encodeURIComponent(slug)}`;
}

function clerkDisplayName(user: {
  firstName: string | null;
  lastName: string | null;
  emailAddresses: Array<{ emailAddress: string }>;
}) {
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return name || user.emailAddresses[0]?.emailAddress || '';
}

function isUniqueEnrollmentConflict(error: {
  code?: string;
  message?: string;
} | null | undefined) {
  if (!error) return false;
  if (error.code === '23505') return true;
  const message = error.message || '';
  return (
    message.includes('unique_user_course_enrollment') ||
    message.includes('duplicate key')
  );
}

type EnrollmentRow = {
  id: string;
  course_id: string;
  user_id: string;
  enrolled_at: string | null;
  progress_percentage: number | null;
  is_active: boolean | null;
  tier_id: string | null;
};

const ENROLLMENT_SELECT =
  'id, course_id, user_id, enrolled_at, progress_percentage, is_active, tier_id';


async function requireLmsOrStudentsAdmin() {
  const { userId } = await auth();
  if (!userId) {
    return { error: 'Unauthorized' as const, status: 401 as const, supabase: null };
  }

  const supabase = getServiceSupabase();
  const learningSupabase = getLearningSupabase();
  let rows: Awaited<ReturnType<typeof loadUserAccessRows>>;
  try {
    rows = await loadUserAccessRows(supabase, userId);
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : 'Error',
      status: 500 as const,
      supabase: null,
    };
  }

  const isSuperAdmin = rows.some((r) => r.is_super_admin === true);
  const allowed = isSuperAdmin ||
    rows.some((r) =>
      ['students', 'student', 'lms', 'courses', 'lms-2'].includes(r.module_key)
    );

  if (!allowed) {
    return { error: 'Forbidden' as const, status: 403 as const, supabase: null };
  }

  return { error: null, status: 200 as const, supabase, learningSupabase };
}

/**
 * Admin enrollment read (bypasses anon RLS).
 * POST { courseIds?: string[], courseId?: string }
 * When no course filter is supplied, all active enrollments are returned.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireLmsOrStudentsAdmin();
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json(
      { error: authResult.error },
      { status: authResult.status }
    );
  }

  const body = await request.json().catch(() => ({}));
  const courseId =
    typeof body.courseId === 'string' ? body.courseId.trim() : '';
  const courseIds = Array.isArray(body.courseIds)
    ? body.courseIds.map(String).filter(Boolean)
    : [];

  let query = authResult.supabase
    .from('myuni_enrollments')
    .select(
      'id, course_id, user_id, enrolled_at, progress_percentage, is_active, tier_id'
    );

  if (courseId) {
    query = query.eq('course_id', courseId);
  } else if (courseIds.length > 0) {
    query = query.in('course_id', courseIds);
  }

  // Include active + null (legacy rows)
  query = query.or('is_active.eq.true,is_active.is.null');

  const { data, error } = await query.limit(10000);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const enrollments = (data || []).filter(
    (row) => row.is_active !== false
  );

  if (body.includeDetails !== true) {
    return NextResponse.json({ enrollments, count: enrollments.length });
  }

  const enrollmentCourseIds = [
    ...new Set(enrollments.map((row) => row.course_id).filter(Boolean)),
  ];
  let orders: Array<Record<string, unknown>> = [];

  if (enrollmentCourseIds.length > 0) {
    const { data: orderRows, error: ordersError } = await authResult.supabase
      .from('orders')
      .select(
        'orderid, courseid, coursename, amount, discountcode, discountamount, useremail, enrolled, status, paymentmethod, created_at, custom_data'
      )
      .in('courseid', [...enrollmentCourseIds, 'CART'])
      .limit(5000);

    if (ordersError) {
      return NextResponse.json({ error: ordersError.message }, { status: 500 });
    }
    orders = (orderRows || []) as Array<Record<string, unknown>>;
  }

  const learning = authResult.learningSupabase!;
  const userIds = [...new Set(enrollments.map(row => row.user_id).filter(Boolean))];
  let courses: Record<string, unknown>[] = [];
  let lessons: Record<string, unknown>[] = [];
  let tiers: Record<string, unknown>[] = [];
  let tierSessions: Record<string, unknown>[] = [];
  let progress: Record<string, unknown>[] = [];

  if (enrollmentCourseIds.length > 0) {
    const [coursesResult, lessonsResult, tiersResult] = await Promise.all([
      learning.from('myuni_courses').select('id, title, slug').in('id', enrollmentCourseIds),
      learning.from('myuni_course_lessons').select(`
        id, title, lesson_type, order_index,
        myuni_course_sections!inner (id, title, order_index, course_id)
      `).in('myuni_course_sections.course_id', enrollmentCourseIds),
      learning.from('myuni_course_tiers').select('id, course_id, title, slug, is_full_course, session_labels, is_active').in('course_id', enrollmentCourseIds),
    ]);
    const contentError = coursesResult.error || lessonsResult.error;
    if (contentError) return NextResponse.json({ error: contentError.message }, { status: 500 });
    if (tiersResult.error) console.warn('Course tiers fetch skipped:', tiersResult.error.message);
    courses = coursesResult.data || [];
    lessons = lessonsResult.data || [];
    tiers = tiersResult.data || [];

    const tierIds = tiers.map(row => String(row.id)).filter(Boolean);
    const lessonIds = lessons.map(row => String(row.id)).filter(Boolean);
    const [sessionsResult, progressResult] = await Promise.all([
      tierIds.length
        ? learning.from('myuni_tier_sessions').select('tier_id, order_index, myuni_live_sessions (id, title, session_number)').in('tier_id', tierIds)
        : Promise.resolve({ data: [], error: null }),
      lessonIds.length && userIds.length
        ? learning.from('myuni_user_progress').select('user_id, lesson_id, is_completed, watch_time_seconds, quiz_score, updated_at').in('lesson_id', lessonIds).in('user_id', userIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (sessionsResult.error) console.warn('Tier sessions fetch skipped:', sessionsResult.error.message);
    if (progressResult.error) return NextResponse.json({ error: progressResult.error.message }, { status: 500 });
    tierSessions = sessionsResult.data || [];
    progress = progressResult.data || [];
  }

  return NextResponse.json({
    enrollments,
    orders,
    courses,
    lessons,
    tiers,
    tierSessions,
    progress,
    count: enrollments.length,
  });
}

/**
 * Admin manual enroll by email.
 * PUT { courseId, email, tierIds?, tierId?, locale? }
 */
export async function PUT(request: NextRequest) {
  const authResult = await requireLmsOrStudentsAdmin();
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json(
      { error: authResult.error },
      { status: authResult.status }
    );
  }

  const body = await request.json().catch(() => ({}));
  const courseId =
    typeof body.courseId === 'string' ? body.courseId.trim() : '';
  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const requestedTierId =
    typeof body.tierId === 'string' && body.tierId.trim()
      ? body.tierId.trim()
      : null;
  const locale =
    typeof body.locale === 'string' && body.locale.trim()
      ? body.locale.trim()
      : 'tr';

  if (!courseId) {
    return NextResponse.json({ error: 'courseId required' }, { status: 400 });
  }
  if (!email || !email.includes('@')) {
    return NextResponse.json({ error: 'Valid email required' }, { status: 400 });
  }

  const { data: course, error: courseError } = await authResult.learningSupabase
    .from('myuni_courses')
    .select('id, title, slug, current_participants')
    .eq('id', courseId)
    .maybeSingle();

  if (courseError) {
    return NextResponse.json({ error: courseError.message }, { status: 500 });
  }
  if (!course) {
    return NextResponse.json({ error: 'Course not found' }, { status: 404 });
  }

  const tierResult = await resolveEnrollmentTierId(
    authResult.learningSupabase,
    courseId,
    requestedTierId
  );
  if (tierResult.error) {
    return NextResponse.json({ error: tierResult.error }, { status: 400 });
  }
  const tierId = tierResult.tierId;

  const clerkUser = await findSiteClerkUserByEmail(email);

  if (!clerkUser) {
    const safeLocale = locale === 'en' ? 'en' : 'tr';
    const token = createCourseEnrollmentToken(email, courseId, tierId);
    const claimUrl = new URL(
      '/api/lms/claim-enrollment',
      getMailSafeAppBaseUrl()
    );
    claimUrl.searchParams.set('token', token);
    claimUrl.searchParams.set('locale', safeLocale);

    // After the invitee creates their account, Clerk must send them back to
    // claim-enrollment so the course row is written with their new user id.
    try {
      const siteClerk = getSiteClerkClient() || (await clerkClient());
      await siteClerk.invitations.createInvitation({
        emailAddress: email,
        redirectUrl: claimUrl.toString(),
        publicMetadata: {
          pendingCourseId: courseId,
          pendingCourseLocale: safeLocale,
          pendingTierId: tierId,
        },
        notify: false,
      });
    } catch (inviteError) {
      // The signed claim link remains sufficient if Clerk invitation creation
      // is unavailable or an account was created during this request.
      console.warn('Course Clerk invitation skipped:', inviteError);
    }

    const mail = await sendCourseEnrollmentEmail({
      to: email,
      name: email,
      courseTitle: course.title || 'MyUNI',
      courseUrl: claimUrl.toString(),
      locale: safeLocale,
      invited: true,
    });

    return NextResponse.json({
      success: true,
      invited: true,
      alreadyEnrolled: false,
      emailSent: Boolean(mail.success),
      emailWarning: mail.success ? undefined : mail.error || 'Email send failed',
    });
  }

  const userId = clerkUser.id;
  const userEmail =
    clerkUser.emailAddresses.find(
      (e) => e.emailAddress.toLowerCase() === email
    )?.emailAddress ||
    clerkUser.emailAddresses[0]?.emailAddress ||
    email;
  const userName = clerkDisplayName(clerkUser);

  const loadEnrollmentRows = async () => {
    const { data, error } = await authResult.supabase
      .from('myuni_enrollments')
      .select(ENROLLMENT_SELECT)
      .eq('course_id', courseId)
      .eq('user_id', userId)
      .limit(50);
    return {
      rows: (data || []) as EnrollmentRow[],
      error,
    };
  };

  const { rows: courseRows, error: existingError } = await loadEnrollmentRows();
  if (existingError) {
    return NextResponse.json({ error: existingError.message }, { status: 500 });
  }

  const userPayload = { id: userId, email: userEmail, name: userName };

  const respondExisting = async (row: EnrollmentRow) => {
    if ((row.tier_id ?? null) === tierId) {
      return NextResponse.json({
        success: true,
        alreadyEnrolled: true,
        emailSent: false,
        enrollment: row,
        user: userPayload,
      });
    }

    // One active row per user and course, so a new package replaces the old one.
    const { data: switched, error: switchError } = await authResult.supabase
      .from('myuni_enrollments')
      .update({ tier_id: tierId })
      .eq('id', row.id)
      .select(ENROLLMENT_SELECT)
      .single();

    if (switchError || !switched) {
      return NextResponse.json(
        { error: switchError?.message || 'Failed to update package' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      alreadyEnrolled: false,
      packageChanged: true,
      emailSent: false,
      enrollment: switched,
      user: userPayload,
    });
  };

  /** After a unique_user_course_enrollment hit, reuse the row that already won. */
  const recoverFromUniqueConflict = async (): Promise<
    NextResponse | { enrollment: EnrollmentRow }
  > => {
    const { rows, error } = await loadEnrollmentRows();
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    const active = rows.find((row) => row.is_active !== false);
    if (active) return respondExisting(active);

    const inactive = rows.find((row) => row.is_active === false);
    if (inactive) {
      const { data: reactivated, error: reactivateError } =
        await authResult.supabase
          .from('myuni_enrollments')
          .update({
            is_active: true,
            tier_id: tierId,
            enrolled_at: new Date().toISOString(),
            progress_percentage: inactive.progress_percentage ?? 0,
          })
          .eq('id', inactive.id)
          .select(ENROLLMENT_SELECT)
          .single();
      if (!reactivateError && reactivated) {
        return { enrollment: reactivated as EnrollmentRow };
      }
    }

    return NextResponse.json({
      success: true,
      alreadyEnrolled: true,
      emailSent: false,
      user: userPayload,
    });
  };

  const activeRow = courseRows.find((row) => row.is_active !== false);
  if (activeRow) {
    return respondExisting(activeRow);
  }

  const inactiveRow = courseRows.find((row) => row.is_active === false);
  let enrollment: EnrollmentRow | null = null;

  if (inactiveRow) {
    const { data: reactivated, error: reactivateError } = await authResult.supabase
      .from('myuni_enrollments')
      .update({
        is_active: true,
        tier_id: tierId,
        enrolled_at: new Date().toISOString(),
        progress_percentage: inactiveRow.progress_percentage ?? 0,
      })
      .eq('id', inactiveRow.id)
      .select(ENROLLMENT_SELECT)
      .single();

    if (reactivateError || !reactivated) {
      if (!isUniqueEnrollmentConflict(reactivateError)) {
        return NextResponse.json(
          {
            error:
              reactivateError?.message || 'Failed to reactivate enrollment',
          },
          { status: 500 }
        );
      }
      const recovered = await recoverFromUniqueConflict();
      if (recovered instanceof NextResponse) return recovered;
      enrollment = recovered.enrollment;
    } else {
      enrollment = reactivated as EnrollmentRow;
    }
  } else {
    const { data: inserted, error: insertError } = await authResult.supabase
      .from('myuni_enrollments')
      .insert([
        {
          course_id: courseId,
          user_id: userId,
          enrolled_at: new Date().toISOString(),
          progress_percentage: 0,
          is_active: true,
          tier_id: tierId,
        },
      ])
      .select(ENROLLMENT_SELECT)
      .single();

    if (insertError || !inserted) {
      if (!isUniqueEnrollmentConflict(insertError)) {
        return NextResponse.json(
          { error: insertError?.message || 'Failed to create enrollment' },
          { status: 500 }
        );
      }
      const recovered = await recoverFromUniqueConflict();
      if (recovered instanceof NextResponse) return recovered;
      enrollment = recovered.enrollment;
    } else {
      enrollment = inserted as EnrollmentRow;
    }
  }

  if (!enrollment) {
    return NextResponse.json({
      success: true,
      alreadyEnrolled: true,
      emailSent: false,
      user: userPayload,
    });
  }

  await authResult.learningSupabase
    .from('myuni_courses')
    .update({
      current_participants: (course.current_participants || 0) + 1,
    })
    .eq('id', courseId);

  const courseUrl = publicCourseUrl(locale === 'en' ? 'en' : 'tr', course.slug || course.id);
  const mail = await sendCourseEnrollmentEmail({
    to: userEmail,
    name: userName,
    courseTitle: course.title || 'MyUNI',
    courseUrl,
    locale: locale === 'en' ? 'en' : 'tr',
  });

  return NextResponse.json({
    success: true,
    alreadyEnrolled: false,
    emailSent: Boolean(mail.success),
    emailWarning: mail.success ? undefined : mail.error || 'Email send failed',
    enrollment,
    user: userPayload,
  });
}

/**
 * Remove a participant from one course without deleting progress/payment history.
 * DELETE { courseId, userId }
 */
export async function DELETE(request: NextRequest) {
  const authResult = await requireLmsOrStudentsAdmin();
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json(
      { error: authResult.error },
      { status: authResult.status }
    );
  }

  const body = await request.json().catch(() => ({}));
  const courseId =
    typeof body.courseId === 'string' ? body.courseId.trim() : '';
  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  if (!courseId || !userId) {
    return NextResponse.json(
      { error: 'courseId and userId required' },
      { status: 400 }
    );
  }

  const { data: allActiveRows, error: enrollmentError } = await authResult.supabase
    .from('myuni_enrollments')
    .select('id, tier_id')
    .eq('course_id', courseId)
    .eq('user_id', userId)
    .or('is_active.eq.true,is_active.is.null');
  if (enrollmentError) {
    return NextResponse.json({ error: enrollmentError.message }, { status: 500 });
  }

  const targetRows = allActiveRows || [];
  if (!targetRows.length) {
    return NextResponse.json({ success: true, alreadyRemoved: true });
  }

  // A previously removed row already occupies the inactive slot of the unique
  // (user, course, is_active) key, so clear it before deactivating this one.
  const { data: inactiveRows } = await authResult.supabase
    .from('myuni_enrollments')
    .select('id')
    .eq('course_id', courseId)
    .eq('user_id', userId)
    .eq('is_active', false);
  if (inactiveRows?.length) {
    await authResult.supabase
      .from('myuni_enrollments')
      .delete()
      .in(
        'id',
        inactiveRows.map((row) => row.id)
      );
  }

  const { error: removeError } = await authResult.supabase
    .from('myuni_enrollments')
    .update({ is_active: false })
    .in(
      'id',
      targetRows.map((row) => row.id)
    );
  if (removeError) {
    return NextResponse.json({ error: removeError.message }, { status: 500 });
  }

  const { data: course } = await authResult.learningSupabase
    .from('myuni_courses')
    .select('current_participants')
    .eq('id', courseId)
    .maybeSingle();
  if (course) {
    await authResult.learningSupabase
      .from('myuni_courses')
      .update({
        current_participants: Math.max(
          0,
          (course.current_participants || 0) - 1
        ),
      })
      .eq('id', courseId);
  }

  return NextResponse.json({
    success: true,
    alreadyRemoved: false,
    removedEnrollments: targetRows.length,
  });
}
