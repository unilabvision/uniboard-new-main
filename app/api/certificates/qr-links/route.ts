import { NextRequest, NextResponse } from 'next/server';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';
import {
  normalizeCertificateQrLabel,
  normalizeCertificateQrUrl,
} from '@/app/lib/certificates/qrLinks';

type ApplyRow = {
  certificateId?: unknown;
  targetUrl?: unknown;
  label?: unknown;
  expectedUpdatedAt?: unknown;
};

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function PATCH(request: NextRequest) {
  const authResult = await requireCertificatesCapability('qr_links');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const organizationSlug = text(body.organizationSlug, 120);
  const courseName = text(body.courseName, 300);
  const rawRows = Array.isArray(body.rows) ? (body.rows as ApplyRow[]) : [];
  if (!organizationSlug || !courseName || rawRows.length < 1 || rawRows.length > 500) {
    return NextResponse.json({ error: 'Invalid organization, course or row count' }, { status: 400 });
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && !allowedSlugs.includes(organizationSlug)) {
    return NextResponse.json({ error: 'Forbidden organization' }, { status: 403 });
  }

  const rows = rawRows.map((row) => ({
    id: Number(row.certificateId),
    qr_target_url: normalizeCertificateQrUrl(row.targetUrl),
    qr_scan_text: normalizeCertificateQrLabel(row.label),
    expected_updated_at: text(row.expectedUpdatedAt, 40),
  }));
  if (
    rows.some(
      (row) =>
        !Number.isSafeInteger(row.id) ||
        row.id <= 0 ||
        !row.qr_target_url ||
        !/^\d{4}-\d{2}-\d{2}T/.test(row.expected_updated_at)
    ) ||
    new Set(rows.map((row) => row.id)).size !== rows.length
  ) {
    return NextResponse.json({ error: 'One or more update rows are invalid' }, { status: 400 });
  }

  const { data, error } = await authResult.supabase.rpc('apply_certificate_qr_links', {
    p_organization_slug: organizationSlug,
    p_course_name: courseName,
    p_rows: rows,
  });
  if (error) {
    const conflict = error.code === '40001' || /batch rejected/i.test(error.message);
    return NextResponse.json(
      { error: conflict ? 'Certificates changed after preview. Preview the file again.' : error.message },
      { status: conflict ? 409 : 500 }
    );
  }
  return NextResponse.json({ success: true, updated: data || [] });
}
