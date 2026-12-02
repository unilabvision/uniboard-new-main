import 'server-only';

import {
  getIdentityAdminClient,
  getLearningAdminClient,
} from '@/app/lib/supabase/adminDatabases.server';
import { ensureCourseCertificate } from './courseCertificate.server';

export type CourseProgressResult = {
  courseId: string;
  completedLessons: number;
  totalLessons: number;
  progressPercentage: number;
  certificateUrl: string | null;
};

export async function calculateAndSyncCourseProgress(
  userId: string,
  courseId: string
): Promise<CourseProgressResult> {
  const identity = getIdentityAdminClient();
  const learning = getLearningAdminClient();

  const { data: enrollment, error: enrollmentError } = await identity
    .from('myuni_enrollments')
    .select('id,progress_percentage')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .eq('is_active', true)
    .maybeSingle();

  if (enrollmentError) throw new Error(enrollmentError.message);
  if (!enrollment) throw new Error('Enrollment not found');

  const { data: sections, error: sectionsError } = await learning
    .from('myuni_course_sections')
    .select('id')
    .eq('course_id', courseId)
    .eq('is_active', true);
  if (sectionsError) throw new Error(sectionsError.message);

  const sectionIds = (sections || []).map((section) => section.id);
  let lessonIds: string[] = [];
  if (sectionIds.length > 0) {
    const { data: lessons, error: lessonsError } = await learning
      .from('myuni_course_lessons')
      .select('id')
      .in('section_id', sectionIds)
      .eq('is_active', true);
    if (lessonsError) throw new Error(lessonsError.message);
    lessonIds = (lessons || []).map((lesson) => lesson.id);
  }

  let completedLessons = 0;
  let latestCompletedAt: string | null = null;
  if (lessonIds.length > 0) {
    const { data: completedRows, error: completedError } = await learning
      .from('myuni_user_progress')
      .select('lesson_id,completed_at')
      .eq('user_id', userId)
      .eq('is_completed', true)
      .in('lesson_id', lessonIds);
    if (completedError) throw new Error(completedError.message);

    completedLessons = new Set((completedRows || []).map((row) => row.lesson_id)).size;
    latestCompletedAt = (completedRows || []).reduce<string | null>((latest, row) => {
      if (!row.completed_at) return latest;
      return !latest || row.completed_at > latest ? row.completed_at : latest;
    }, null);
  }

  const totalLessons = lessonIds.length;
  const progressPercentage =
    totalLessons > 0 ? Math.min(100, Math.round((completedLessons / totalLessons) * 100)) : 0;

  if (enrollment.progress_percentage !== progressPercentage) {
    const { error: updateError } = await identity
      .from('myuni_enrollments')
      .update({ progress_percentage: progressPercentage })
      .eq('id', enrollment.id);
    if (updateError) throw new Error(updateError.message);
  }

  let certificateUrl: string | null = null;
  if (progressPercentage === 100) {
    try {
      const certificate = await ensureCourseCertificate(
        userId,
        courseId,
        latestCompletedAt || new Date().toISOString()
      );
      certificateUrl = certificate?.certificate_url || null;
    } catch {
      // Progress remains valid. A later authenticated read safely retries issuance.
      certificateUrl = null;
    }
  }

  return {
    courseId,
    completedLessons,
    totalLessons,
    progressPercentage,
    certificateUrl,
  };
}
