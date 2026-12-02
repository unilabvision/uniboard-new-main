import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import {
  getIdentityAdminClient,
  getLearningAdminClient,
} from '@/app/lib/supabase/adminDatabases.server';
import { getStudentCertificate } from '@/app/lib/lms/courseCertificate.server';
import { calculateAndSyncCourseProgress } from '@/app/lib/lms/studentProgress.server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const identity = getIdentityAdminClient();
  const learning = getLearningAdminClient();
  const courseId = request.nextUrl.searchParams.get('courseId')?.trim();

  let enrollmentQuery = identity
    .from('myuni_enrollments')
    .select('id,course_id,enrolled_at,progress_percentage,is_active,tier_id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .order('enrolled_at', { ascending: false })
    .limit(200);
  if (courseId) enrollmentQuery = enrollmentQuery.eq('course_id', courseId);

  const { data: enrollmentRows, error: enrollmentError } = await enrollmentQuery;
  if (enrollmentError) {
    return NextResponse.json({ error: enrollmentError.message }, { status: 500 });
  }

  const enrollments = enrollmentRows || [];
  if (enrollments.length === 0) {
    return NextResponse.json(courseId ? { enrollment: null } : { enrollments: [] });
  }

  const courseIds = [...new Set(enrollments.map((row) => row.course_id))];
  const { data: courses, error: coursesError } = await learning
    .from('myuni_courses')
    .select(
      'id,slug,title,description,instructor_name,thumbnail_url,duration,level,course_type,is_active'
    )
    .in('id', courseIds);
  if (coursesError) {
    return NextResponse.json({ error: coursesError.message }, { status: 500 });
  }

  const courseById = new Map((courses || []).map((course) => [course.id, course]));
  const results = await Promise.all(
    enrollments.map(async (enrollment) => {
      const progress = await calculateAndSyncCourseProgress(userId, enrollment.course_id);
      const certificate =
        progress.progressPercentage === 100
          ? await getStudentCertificate(userId, enrollment.course_id)
          : null;
      return {
        ...enrollment,
        progress_percentage: progress.progressPercentage,
        myuni_courses: courseById.get(enrollment.course_id) || null,
        certificate,
      };
    })
  );

  return NextResponse.json(
    courseId ? { enrollment: results[0] || null } : { enrollments: results },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { courseId?: unknown };
  const courseId = typeof body.courseId === 'string' ? body.courseId.trim() : '';
  if (!courseId) {
    return NextResponse.json({ error: 'courseId is required' }, { status: 400 });
  }

  const identity = getIdentityAdminClient();
  const learning = getLearningAdminClient();
  const { data: course, error: courseError } = await learning
    .from('myuni_courses')
    .select(
      'id,price,is_registration_open,registration_deadline,max_participants,current_participants'
    )
    .eq('id', courseId)
    .eq('is_active', true)
    .maybeSingle();
  if (courseError) return NextResponse.json({ error: courseError.message }, { status: 500 });
  if (!course) return NextResponse.json({ error: 'Course not found' }, { status: 404 });
  if (Number(course.price) > 0) {
    return NextResponse.json({ error: 'Paid enrollment must use checkout' }, { status: 403 });
  }
  if (course.is_registration_open === false) {
    return NextResponse.json({ error: 'Registration is closed' }, { status: 409 });
  }
  if (
    course.registration_deadline &&
    new Date(course.registration_deadline).getTime() < Date.now()
  ) {
    return NextResponse.json({ error: 'Registration deadline has passed' }, { status: 409 });
  }
  if (
    course.max_participants &&
    (course.current_participants || 0) >= course.max_participants
  ) {
    return NextResponse.json({ error: 'Course is full' }, { status: 409 });
  }

  const { data: existing, error: existingError } = await identity
    .from('myuni_enrollments')
    .select('id,course_id,user_id,enrolled_at,progress_percentage,is_active,tier_id')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .eq('is_active', true)
    .maybeSingle();
  if (existingError) {
    return NextResponse.json({ error: existingError.message }, { status: 500 });
  }
  if (existing) return NextResponse.json({ enrollment: existing });

  const { data: enrollment, error: insertError } = await identity
    .from('myuni_enrollments')
    .insert({
      user_id: userId,
      course_id: courseId,
      enrolled_at: new Date().toISOString(),
      progress_percentage: 0,
      is_active: true,
    })
    .select('id,course_id,user_id,enrolled_at,progress_percentage,is_active,tier_id')
    .single();
  if (insertError) return NextResponse.json({ error: insertError.message }, { status: 500 });

  await learning
    .from('myuni_courses')
    .update({ current_participants: (course.current_participants || 0) + 1 })
    .eq('id', courseId);

  return NextResponse.json({ enrollment }, { status: 201 });
}
