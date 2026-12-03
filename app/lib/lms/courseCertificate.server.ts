import 'server-only';

import { clerkClient } from '@clerk/nextjs/server';
import {
  buildCertificatePublicUrl,
  generateCertificateNumber,
} from '@/app/lib/certificates/issuance';
import {
  getIdentityAdminClient,
  getLearningAdminClient,
} from '@/app/lib/supabase/adminDatabases.server';

export type StudentCertificate = {
  id: string;
  certificate_number: string;
  certificate_url: string;
  issue_date: string;
};

function isTrustedCertificateUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'certificates.myunilab.net';
  } catch {
    return false;
  }
}

type CourseRow = {
  title: string;
  instructor_name: string | null;
  duration: string | null;
};

async function getStudentName(userId: string): Promise<string> {
  const identity = getIdentityAdminClient();
  const { data: profile } = await identity
    .from('user_profiles')
    .select('first_name,last_name')
    .eq('clerk_id', userId)
    .maybeSingle();

  const profileName = [profile?.first_name, profile?.last_name]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (profileName) return profileName;

  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  return (
    [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
    user.username ||
    'MyUNI Öğrencisi'
  );
}

export async function getStudentCertificate(
  userId: string,
  courseId: string
): Promise<StudentCertificate | null> {
  const identity = getIdentityAdminClient();
  const { data, error } = await identity
    .from('myuni_certificates')
    .select('id,certificate_number,certificate_url,issue_date')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .eq('is_active', true)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data || !isTrustedCertificateUrl(data.certificate_url)) return null;
  return data as StudentCertificate;
}

/**
 * Creates one course certificate per user/course. The existing course certificate
 * is used as the rendering blueprint, so organization and template settings stay
 * consistent with previously issued certificates.
 */
export async function ensureCourseCertificate(
  userId: string,
  courseId: string,
  completedAt: string
): Promise<StudentCertificate | null> {
  const existing = await getStudentCertificate(userId, courseId);
  if (existing) return existing;

  const identity = getIdentityAdminClient();
  const learning = getLearningAdminClient();

  const [{ data: course, error: courseError }, { data: blueprint, error: blueprintError }] =
    await Promise.all([
      learning
        .from('myuni_courses')
        .select('title,instructor_name,duration')
        .eq('id', courseId)
        .eq('is_active', true)
        .maybeSingle(),
      identity
        .from('myuni_certificates')
        .select(
          'certificate_number,instructor_name,course_duration,organization_name,organization_description,instructor_bio'
        )
        .eq('course_id', courseId)
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  if (courseError) throw new Error(courseError.message);
  if (blueprintError) throw new Error(blueprintError.message);
  if (!course || !blueprint?.certificate_number) return null;

  const { data: publicBlueprint, error: publicBlueprintError } = await identity
    .from('certificates')
    .select(
      'organization,instructor_bio,organization_description,course_images,course_logo,language,certificate_title,provider_text,instructor_label,date_label,certificate_number_label,qr_target_url,qr_scan_text,total_hours_label,completion_text,organization_slug,skills_label,template_id,description'
    )
    .eq('certificatenumber', blueprint.certificate_number)
    .maybeSingle();

  if (publicBlueprintError) throw new Error(publicBlueprintError.message);
  if (!publicBlueprint?.template_id || !publicBlueprint.organization_slug) return null;

  const studentName = await getStudentName(userId);
  const { data: organization } = await identity
    .from('organizations')
    .select('name,slug,abbreviation')
    .eq('slug', publicBlueprint.organization_slug)
    .maybeSingle();

  const certificateNumber = generateCertificateNumber({
    name: organization?.name || publicBlueprint.organization,
    slug: organization?.slug || publicBlueprint.organization_slug,
    abbreviation: organization?.abbreviation || null,
  });
  const certificateUrl = buildCertificatePublicUrl(
    publicBlueprint.organization_slug,
    certificateNumber
  );
  const issuedAt = new Date(completedAt).toISOString();
  const courseRow = course as CourseRow;

  const { data: publicCertificate, error: publicCertificateError } = await identity
    .from('certificates')
    .insert({
      certificatenumber: certificateNumber,
      fullname: studentName,
      coursename: courseRow.title,
      issuedate: issuedAt.slice(0, 10),
      certificateurl: certificateUrl,
      organization: publicBlueprint.organization,
      instructor: courseRow.instructor_name || blueprint.instructor_name || '',
      duration: courseRow.duration || blueprint.course_duration || '',
      instructor_bio: publicBlueprint.instructor_bio || blueprint.instructor_bio || '',
      organization_description:
        publicBlueprint.organization_description || blueprint.organization_description || '',
      course_images: publicBlueprint.course_images,
      course_logo: publicBlueprint.course_logo,
      language: publicBlueprint.language || 'tr',
      certificate_title: publicBlueprint.certificate_title || 'Başarı Sertifikası',
      provider_text: publicBlueprint.provider_text,
      instructor_label: publicBlueprint.instructor_label,
      date_label: publicBlueprint.date_label,
      certificate_number_label: publicBlueprint.certificate_number_label,
      qr_scan_text: publicBlueprint.qr_scan_text,
      qr_target_url: publicBlueprint.qr_target_url,
      total_hours_label: publicBlueprint.total_hours_label,
      completion_text: publicBlueprint.completion_text,
      organization_slug: publicBlueprint.organization_slug,
      skills_label: publicBlueprint.skills_label,
      template_id: publicBlueprint.template_id,
      description: publicBlueprint.description,
      created_at: issuedAt,
      updated_at: issuedAt,
    })
    .select('id')
    .single();

  if (publicCertificateError) {
    if (publicCertificateError.code === '23505') {
      return getStudentCertificate(userId, courseId);
    }
    throw new Error(publicCertificateError.message);
  }

  const { data: linkedCertificate, error: linkError } = await identity
    .from('myuni_certificates')
    .upsert(
      {
        certificate_number: certificateNumber,
        user_id: userId,
        course_id: courseId,
        student_full_name: studentName,
        course_name: courseRow.title,
        instructor_name: courseRow.instructor_name || blueprint.instructor_name || '',
        course_duration: courseRow.duration || blueprint.course_duration || '',
        organization_name:
          organization?.name || blueprint.organization_name || publicBlueprint.organization || '',
        organization_description:
          blueprint.organization_description || publicBlueprint.organization_description || '',
        instructor_bio: blueprint.instructor_bio || publicBlueprint.instructor_bio || '',
        issue_date: issuedAt,
        certificate_url: certificateUrl,
        is_active: true,
        certificate_metadata: {
          source: 'course_completion',
          public_certificate_id: publicCertificate.id,
        },
        updated_at: issuedAt,
      },
      { onConflict: 'user_id,course_id' }
    )
    .select('id,certificate_number,certificate_url,issue_date')
    .single();

  if (linkError) {
    await identity.from('certificates').delete().eq('id', publicCertificate.id);
    throw new Error(linkError.message);
  }
  return linkedCertificate as StudentCertificate;
}
