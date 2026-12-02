export interface Enrollment {
  id?: string;
  course_id: string;
  user_id?: string;
  enrolled_at: string;
  progress_percentage: number;
  is_active: boolean;
  tier_id?: string | null;
  certificate?: {
    id: string;
    certificate_number: string;
    certificate_url: string;
    issue_date: string;
  } | null;
}

async function readJson(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Enrollment request failed');
  return payload;
}

export async function getUserEnrollment(
  _userId: string,
  courseId: string
): Promise<Enrollment | null> {
  void _userId;
  const response = await fetch(
    `/api/lms/student/enrollments?courseId=${encodeURIComponent(courseId)}`,
    { cache: 'no-store' }
  );
  const payload = await readJson(response);
  return payload.enrollment || null;
}

export async function enrollUser(_userId: string, courseId: string): Promise<Enrollment> {
  void _userId;
  const response = await fetch('/api/lms/student/enrollments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId }),
  });
  const payload = await readJson(response);
  return payload.enrollment;
}

export async function getUserEnrolledCourses(_userId: string) {
  void _userId;
  const response = await fetch('/api/lms/student/enrollments', { cache: 'no-store' });
  const payload = await readJson(response);
  return payload.enrollments || [];
}
