import { NextRequest, NextResponse } from 'next/server';
import { sendCertificateCompletionEmail } from '@/app/_services/emailService';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';

const MAX_EMAILS_PER_REQUEST = 500;
const EMAIL_CONCURRENCY = 10;

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase().slice(0, 320);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesCapability('create');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const rawCertificates = Array.isArray(body.certificates)
    ? (body.certificates as Array<Record<string, unknown>>)
    : [];
  if (rawCertificates.length === 0 || rawCertificates.length > MAX_EMAILS_PER_REQUEST) {
    return NextResponse.json(
      { success: false, error: `Certificate count must be between 1 and ${MAX_EMAILS_PER_REQUEST}` },
      { status: 400 }
    );
  }

  const recipientById = new Map<number, string>();
  for (const item of rawCertificates) {
    const id = Number(item.id);
    const email = normalizeEmail(item.email);
    if (Number.isInteger(id) && id > 0 && email) recipientById.set(id, email);
  }
  const ids = [...recipientById.keys()];
  if (ids.length === 0) {
    return NextResponse.json(
      { success: false, error: 'Valid certificate ids and email addresses are required' },
      { status: 400 }
    );
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && allowedSlugs.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let certificateQuery = authResult.supabase
    .from('certificates')
    .select(
      'id,fullname,coursename,description,certificatenumber,certificateurl,organization,organization_slug,language'
    )
    .in('id', ids);
  if (allowedSlugs) certificateQuery = certificateQuery.in('organization_slug', allowedSlugs);
  const { data: certificates, error: certificateError } = await certificateQuery;
  if (certificateError) {
    return NextResponse.json({ error: certificateError.message }, { status: 500 });
  }
  if ((certificates || []).length !== ids.length) {
    return NextResponse.json(
      { error: 'One or more certificates were not found or are outside your organization scope' },
      { status: 403 }
    );
  }

  const customMessage = typeof body.customMessage === 'string'
    ? body.customMessage.trim().slice(0, 4000)
    : '';
  const requestedLocale = body.locale === 'en' ? 'en' : 'tr';
  const results: Array<{ id: number; success: boolean; error?: string }> = [];

  const authorizedCertificates = certificates || [];
  for (let index = 0; index < authorizedCertificates.length; index += EMAIL_CONCURRENCY) {
    const batch = authorizedCertificates.slice(index, index + EMAIL_CONCURRENCY);
    const batchResults = await Promise.all(batch.map(async (certificate) => {
      const recipientEmail = recipientById.get(Number(certificate.id));
      if (!recipientEmail) {
        return { id: Number(certificate.id), success: false, error: 'Recipient email missing' };
      }

      const result = await sendCertificateCompletionEmail(
        { name: certificate.fullname || 'Değerli Kullanıcı', email: recipientEmail },
        { title: certificate.coursename || 'Sertifika', description: certificate.description || '' },
        certificate.certificatenumber,
        certificate.certificateurl,
        certificate.language === 'en' ? 'en' : requestedLocale,
        customMessage,
        certificate.organization || 'Kurum'
      );
      return {
        id: Number(certificate.id),
        success: Boolean(result.success),
        ...(result.success ? {} : { error: result.error || 'Email could not be sent' }),
      };
    }));
    results.push(...batchResults);
  }

  const sent = results.filter((result) => result.success).length;
  const failed = results.length - sent;
  return NextResponse.json({ success: failed === 0 && sent > 0, sent, failed, results });
}
