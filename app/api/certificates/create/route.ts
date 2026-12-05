import { NextRequest, NextResponse } from 'next/server';
import { requireCertificatesAnyCapability } from '@/app/lib/certificates/access';
import {
  buildCertificatePublicUrl,
  generateCertificateNumber,
} from '@/app/lib/certificates/issuance';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';
import { getLearningAdminClient } from '@/app/lib/supabase/adminDatabases.server';
import {
  normalizeCertificateQrLabel,
  normalizeCertificateQrUrl,
} from '@/app/lib/certificates/qrLinks';

const MAX_RECIPIENTS = 500;

type RecipientInput = {
  name?: unknown;
  email?: unknown;
  qrTargetUrl?: unknown;
  qrScanText?: unknown;
};
type CertificateFields = {
  coursename?: unknown;
  issuedate?: unknown;
  instructor?: unknown;
  duration?: unknown;
  language?: unknown;
  certificate_title?: unknown;
  provider_text?: unknown;
  instructor_label?: unknown;
  date_label?: unknown;
  certificate_number_label?: unknown;
  total_hours_label?: unknown;
  completion_text?: unknown;
  skills_label?: unknown;
  description?: unknown;
};

type QrLayoutInput = {
  x?: unknown;
  y?: unknown;
  size?: unknown;
  enabled?: unknown;
  show_label?: unknown;
  show_hostname?: unknown;
};

function finiteInRange(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function email(value: unknown): string | null {
  const normalized = text(value, 320).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
}

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesAnyCapability(['create', 'qr_links']);
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const organizationSlug = text(body.organizationSlug, 120);
  const templateId = Number(body.templateId);
  const fields = (body.fields || {}) as CertificateFields;
  const rawQrLayout = body.qrLayout as QrLayoutInput | undefined;
  const rawRecipients = Array.isArray(body.recipients)
    ? (body.recipients as RecipientInput[])
    : [];

  if (!organizationSlug || !Number.isInteger(templateId) || templateId <= 0) {
    return NextResponse.json(
      { error: 'organizationSlug and templateId are required' },
      { status: 400 }
    );
  }
  if (rawRecipients.length === 0 || rawRecipients.length > MAX_RECIPIENTS) {
    return NextResponse.json(
      { error: `Recipient count must be between 1 and ${MAX_RECIPIENTS}` },
      { status: 400 }
    );
  }

  const recipients = rawRecipients
    .map((recipient) => ({
      name: text(recipient.name, 200),
      email: email(recipient.email),
      qrTargetUrl:
        typeof recipient.qrTargetUrl === 'string' && recipient.qrTargetUrl.trim()
          ? normalizeCertificateQrUrl(recipient.qrTargetUrl)
          : null,
      qrScanText: normalizeCertificateQrLabel(recipient.qrScanText),
      hadQrTarget: typeof recipient.qrTargetUrl === 'string' && Boolean(recipient.qrTargetUrl.trim()),
    }))
    .filter((recipient) => recipient.name.length > 0);
  if (recipients.length !== rawRecipients.length) {
    return NextResponse.json({ error: 'Every recipient must have a name' }, { status: 400 });
  }
  if (recipients.some((recipient) => recipient.hadQrTarget && !recipient.qrTargetUrl)) {
    return NextResponse.json(
      { error: 'Every QR target must be a valid HTTPS URL without credentials' },
      { status: 400 }
    );
  }
  const recipientEmails = recipients
    .map((recipient) => recipient.email)
    .filter((value): value is string => Boolean(value));
  if (new Set(recipientEmails).size !== recipientEmails.length) {
    return NextResponse.json(
      { error: 'Recipient email addresses must be unique' },
      { status: 400 }
    );
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && !allowedSlugs.includes(organizationSlug)) {
    return NextResponse.json({ error: 'Forbidden organization' }, { status: 403 });
  }

  const [{ data: organization, error: organizationError }, { data: template, error: templateError }] =
    await Promise.all([
      authResult.supabase
        .from('organizations')
        .select('id,name,slug,abbreviation')
        .eq('slug', organizationSlug)
        .maybeSingle(),
      authResult.supabase
        .from('certificate_templates')
        .select('id,organization_slug,design_settings')
        .eq('id', templateId)
        .eq('organization_slug', organizationSlug)
        .maybeSingle(),
    ]);
  if (organizationError) {
    return NextResponse.json({ error: organizationError.message }, { status: 500 });
  }
  if (templateError) {
    return NextResponse.json({ error: templateError.message }, { status: 500 });
  }
  if (!organization || !template) {
    return NextResponse.json({ error: 'Organization or template not found' }, { status: 404 });
  }

  const courseName = text(fields.coursename, 300);
  const description = text(fields.description, 4000);
  const issueDate = text(fields.issuedate, 30);
  if (!courseName || !description || !/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
    return NextResponse.json(
      { error: 'coursename, description and a valid issuedate are required' },
      { status: 400 }
    );
  }

  if (rawQrLayout && typeof rawQrLayout === 'object') {
    const currentDesignSettings = objectValue(template.design_settings);
    const currentLayout = objectValue(currentDesignSettings.layout);
    const currentQr = objectValue(currentLayout.qr_code_position);
    const x = finiteInRange(rawQrLayout.x, 0, 100, Number(currentQr.x) || 90);
    const y = finiteInRange(rawQrLayout.y, 0, 100, Number(currentQr.y) || 74);
    const qrCodePosition = {
      ...currentQr,
      x,
      y,
      x_manual: x,
      y_manual: y,
      size: finiteInRange(rawQrLayout.size, 6, 24, Number(currentQr.size) || 10),
      enabled: rawQrLayout.enabled !== false,
      show_label: rawQrLayout.show_label !== false,
      show_hostname: rawQrLayout.show_hostname !== false,
      align: 'center',
    };
    const { error: layoutError } = await authResult.supabase
      .from('certificate_templates')
      .update({
        design_settings: {
          ...currentDesignSettings,
          layout: { ...currentLayout, qr_code_position: qrCodePosition },
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', templateId)
      .eq('organization_slug', organizationSlug);
    if (layoutError) {
      return NextResponse.json({ error: `QR layout could not be saved: ${layoutError.message}` }, { status: 500 });
    }
  }

  const now = new Date().toISOString();
  const insertRows = recipients.map((recipient) => {
    const certificateNumber = generateCertificateNumber(organization);
    return {
      certificatenumber: certificateNumber,
      fullname: recipient.name,
      coursename: courseName,
      issuedate: issueDate,
      certificateurl: buildCertificatePublicUrl(organizationSlug, certificateNumber),
      organization: organization.name,
      instructor: text(fields.instructor, 300),
      duration: text(fields.duration, 100),
      language: text(fields.language, 10) === 'en' ? 'en' : 'tr',
      certificate_title: text(fields.certificate_title, 300) || 'Başarı Sertifikası',
      provider_text: text(fields.provider_text, 300),
      instructor_label: text(fields.instructor_label, 100),
      date_label: text(fields.date_label, 100),
      certificate_number_label: text(fields.certificate_number_label, 100),
      total_hours_label: text(fields.total_hours_label, 100),
      completion_text: text(fields.completion_text, 500),
      skills_label: text(fields.skills_label, 100),
      qr_target_url: recipient.qrTargetUrl,
      qr_scan_text: recipient.qrScanText || null,
      description,
      organization_slug: organizationSlug,
      template_id: templateId,
      created_at: now,
      updated_at: now,
    };
  });

  const { data: created, error: insertError } = await authResult.supabase
    .from('certificates')
    .insert(insertRows)
    .select(
      'id,fullname,certificatenumber,certificateurl,coursename,description,instructor,organization,organization_slug'
    );
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  const createdRows = created || [];
  const emailByCertificateNumber = new Map(
    insertRows.map((row, index) => [row.certificatenumber, recipients[index].email])
  );
  const validEmails = [...new Set(
    [...emailByCertificateNumber.values()].filter((value): value is string => Boolean(value))
  )];
  let linked = 0;

  if (validEmails.length > 0 && createdRows.length > 0) {
    const learning = getLearningAdminClient();
    const [profileResult, courseResult] = await Promise.all([
      authResult.supabase
        .from('user_profiles')
        .select('clerk_id,email')
        .in('email', validEmails),
      learning
        .from('myuni_courses')
        .select('id,title,instructor_name,duration')
        .eq('title', courseName)
        .eq('is_active', true)
        .limit(2),
    ]);
    if (profileResult.error || courseResult.error) {
      await authResult.supabase
        .from('certificates')
        .delete()
        .in('id', createdRows.map((certificate) => certificate.id));
      return NextResponse.json({ error: 'Account linking lookup failed' }, { status: 500 });
    }

    const profiles = profileResult.data;
    const courses = courseResult.data;

    if ((courses || []).length === 1) {
      const course = courses![0];
      const profileByEmail = new Map(
        (profiles || []).map((profile) => [String(profile.email || '').toLowerCase(), profile])
      );
      const linkRows = createdRows.flatMap((certificate) => {
        const recipientEmail = emailByCertificateNumber.get(certificate.certificatenumber);
        const profile = recipientEmail ? profileByEmail.get(recipientEmail) : null;
        if (!profile?.clerk_id) return [];
        return [{
          certificate_number: certificate.certificatenumber,
          user_id: profile.clerk_id,
          course_id: course.id,
          student_full_name: certificate.fullname,
          course_name: course.title,
          instructor_name: course.instructor_name || certificate.instructor || '',
          course_duration: course.duration || text(fields.duration, 100),
          organization_name: organization.name,
          organization_description: '',
          instructor_bio: '',
          issue_date: issueDate,
          certificate_url: certificate.certificateurl,
          is_active: true,
          certificate_metadata: {
            source: 'manual_certificate_create',
            public_certificate_id: certificate.id,
          },
          updated_at: now,
        }];
      });

      if (linkRows.length > 0) {
        const { data: linkedRows, error: linkError } = await authResult.supabase
          .from('myuni_certificates')
          .upsert(linkRows, { onConflict: 'user_id,course_id' })
          .select('id');
        if (linkError) {
          await authResult.supabase
            .from('certificates')
            .delete()
            .in('id', createdRows.map((certificate) => certificate.id));
          return NextResponse.json(
            { error: `Account linking failed: ${linkError.message}` },
            { status: 500 }
          );
        }
        linked = linkedRows?.length || 0;
      }
    }
  }

  return NextResponse.json({
    certificates: createdRows.map((certificate) => ({
      ...certificate,
      email: emailByCertificateNumber.get(certificate.certificatenumber),
    })),
    linked,
  }, { status: 201 });
}
