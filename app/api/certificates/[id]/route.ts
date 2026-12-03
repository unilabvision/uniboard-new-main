import { NextRequest, NextResponse } from 'next/server';
import {
  requireCertificatesCapability,
  requireCertificatesModuleUser,
} from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';

type RouteContext = { params: Promise<{ id: string }> };

const CERTIFICATE_FIELDS = [
  'id',
  'certificatenumber',
  'fullname',
  'coursename',
  'issuedate',
  'certificateurl',
  'organization',
  'organization_slug',
  'created_at',
  'updated_at',
  'instructor',
  'duration',
  'language',
  'certificate_title',
  'qr_target_url',
  'qr_scan_text',
].join(',');

function parseId(value: string): number | null {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const authResult = await requireCertificatesModuleUser();
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const { id: idParam } = await context.params;
  const certificateId = parseId(idParam);
  if (!certificateId) {
    return NextResponse.json({ error: 'Invalid certificate id' }, { status: 400 });
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && allowedSlugs.length === 0) {
    return NextResponse.json({ error: 'Certificate not found' }, { status: 404 });
  }

  let query = authResult.supabase
    .from('certificates')
    .select(CERTIFICATE_FIELDS)
    .eq('id', certificateId);
  if (allowedSlugs) query = query.in('organization_slug', allowedSlugs);

  const { data, error } = await query.maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Certificate not found' }, { status: 404 });
  return NextResponse.json({ certificate: data });
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const authResult = await requireCertificatesCapability('create');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json(
      { error: authResult.error || 'Unauthorized' },
      { status: authResult.status }
    );
  }

  const { id: idParam } = await context.params;
  const certificateId = parseId(idParam);
  if (!certificateId) {
    return NextResponse.json({ error: 'Invalid certificate id' }, { status: 400 });
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && allowedSlugs.length === 0) {
    return NextResponse.json({ error: 'Certificate not found' }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const source = body as Record<string, unknown>;
  const required = ['certificatenumber', 'fullname', 'coursename', 'issuedate'] as const;
  for (const field of required) {
    if (typeof source[field] !== 'string' || !source[field].trim()) {
      return NextResponse.json({ error: `${field} is required` }, { status: 400 });
    }
  }

  const issueDate = new Date(String(source.issuedate));
  if (Number.isNaN(issueDate.getTime())) {
    return NextResponse.json({ error: 'issuedate is invalid' }, { status: 400 });
  }

  const updateData = {
    certificatenumber: String(source.certificatenumber).trim(),
    fullname: String(source.fullname).trim(),
    coursename: String(source.coursename).trim(),
    issuedate: String(source.issuedate),
    instructor: typeof source.instructor === 'string' ? source.instructor.trim() : '',
    duration: typeof source.duration === 'string' ? source.duration.trim() : '',
    language: typeof source.language === 'string' ? source.language.trim() || 'tr' : 'tr',
    certificate_title:
      typeof source.certificate_title === 'string' ? source.certificate_title.trim() : '',
    updated_at: new Date().toISOString(),
  };

  let query = authResult.supabase
    .from('certificates')
    .update(updateData)
    .eq('id', certificateId);
  if (allowedSlugs) query = query.in('organization_slug', allowedSlugs);

  const { data, error } = await query.select(CERTIFICATE_FIELDS).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Certificate not found' }, { status: 404 });
  return NextResponse.json({ certificate: data });
}
