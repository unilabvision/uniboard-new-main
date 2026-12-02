import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import {
  getIdentityAdminClient,
  getLearningAdminClient,
} from '@/app/lib/supabase/adminDatabases.server';
import { calculateAndSyncCourseProgress } from '@/app/lib/lms/studentProgress.server';

export const dynamic = 'force-dynamic';

async function resolveCourseId(lessonId: string): Promise<string | null> {
  const learning = getLearningAdminClient();
  const { data: lesson, error: lessonError } = await learning
    .from('myuni_course_lessons')
    .select('section_id')
    .eq('id', lessonId)
    .eq('is_active', true)
    .maybeSingle();
  if (lessonError) throw new Error(lessonError.message);
  if (!lesson) return null;

  const { data: section, error: sectionError } = await learning
    .from('myuni_course_sections')
    .select('course_id')
    .eq('id', lesson.section_id)
    .eq('is_active', true)
    .maybeSingle();
  if (sectionError) throw new Error(sectionError.message);
  return section?.course_id || null;
}

async function requireEnrollment(userId: string, courseId: string) {
  const identity = getIdentityAdminClient();
  const { data, error } = await identity
    .from('myuni_enrollments')
    .select('id')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .eq('is_active', true)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}

export async function GET(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const courseId = request.nextUrl.searchParams.get('courseId')?.trim();
  if (!courseId) {
    return NextResponse.json({ error: 'courseId is required' }, { status: 400 });
  }

  try {
    if (!(await requireEnrollment(userId, courseId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const learning = getLearningAdminClient();
    const { data: sections, error: sectionsError } = await learning
      .from('myuni_course_sections')
      .select('id')
      .eq('course_id', courseId)
      .eq('is_active', true);
    if (sectionsError) throw new Error(sectionsError.message);

    const sectionIds = (sections || []).map((section) => section.id);
    if (sectionIds.length === 0) {
      return NextResponse.json({ completedLessonIds: [], progressPercentage: 0 });
    }

    const { data: lessons, error: lessonsError } = await learning
      .from('myuni_course_lessons')
      .select('id')
      .in('section_id', sectionIds)
      .eq('is_active', true);
    if (lessonsError) throw new Error(lessonsError.message);

    const lessonIds = (lessons || []).map((lesson) => lesson.id);
    const { data: completedRows, error: progressError } = lessonIds.length
      ? await learning
          .from('myuni_user_progress')
          .select('lesson_id')
          .eq('user_id', userId)
          .eq('is_completed', true)
          .in('lesson_id', lessonIds)
      : { data: [], error: null };
    if (progressError) throw new Error(progressError.message);

    const progress = await calculateAndSyncCourseProgress(userId, courseId);
    return NextResponse.json({
      completedLessonIds: (completedRows || []).map((row) => row.lesson_id),
      progressPercentage: progress.progressPercentage,
      certificateUrl: progress.certificateUrl,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Progress query failed' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const lessonId = typeof body.lessonId === 'string' ? body.lessonId.trim() : '';
  if (!lessonId) {
    return NextResponse.json({ error: 'lessonId is required' }, { status: 400 });
  }

  try {
    const courseId = await resolveCourseId(lessonId);
    if (!courseId) return NextResponse.json({ error: 'Lesson not found' }, { status: 404 });
    if (!(await requireEnrollment(userId, courseId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const learning = getLearningAdminClient();
    const { data: current, error: currentError } = await learning
      .from('myuni_user_progress')
      .select('video_watch_count,is_completed,completed_at')
      .eq('user_id', userId)
      .eq('lesson_id', lessonId)
      .maybeSingle();
    if (currentError) throw new Error(currentError.message);

    const now = new Date().toISOString();
    const completed = body.completed === true || current?.is_completed === true;
    const watchTimeSeconds = Math.max(0, Math.round(Number(body.watchTimeSeconds) || 0));
    const lastPositionSeconds = Math.max(
      0,
      Math.round(Number(body.lastPositionSeconds) || 0)
    );

    const { error: upsertError } = await learning.from('myuni_user_progress').upsert(
      {
        user_id: userId,
        lesson_id: lessonId,
        watch_time_seconds: watchTimeSeconds,
        last_position_seconds: lastPositionSeconds,
        video_watch_count: (current?.video_watch_count || 0) + 1,
        last_video_watch_at: now,
        is_completed: completed,
        completed_at: completed ? current?.completed_at || now : null,
        updated_at: now,
      },
      { onConflict: 'user_id,lesson_id' }
    );
    if (upsertError) throw new Error(upsertError.message);

    const progress = await calculateAndSyncCourseProgress(userId, courseId);
    return NextResponse.json({ success: true, ...progress });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Progress update failed' },
      { status: 500 }
    );
  }
}
