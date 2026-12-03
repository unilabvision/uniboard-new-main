import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';
import { parseCertificateQrRows } from '@/app/lib/certificates/qrLinks';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 500;

function text(value: FormDataEntryValue | null, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesCapability('qr_links');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  const organizationSlug = text(formData?.get('organizationSlug') || null, 120);
  const courseName = text(formData?.get('courseName') || null, 300);
  if (!(file instanceof File) || !organizationSlug || !courseName) {
    return NextResponse.json(
      { error: 'file, organizationSlug and courseName are required' },
      { status: 400 }
    );
  }
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: 'Excel file must be 5 MB or smaller' }, { status: 400 });
  }
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
    return NextResponse.json({ error: 'Only XLSX, XLS or CSV files are supported' }, { status: 400 });
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && !allowedSlugs.includes(organizationSlug)) {
    return NextResponse.json({ error: 'Forbidden organization' }, { status: 403 });
  }

  let rows: unknown[][];
  try {
    const workbook = XLSX.read(await file.arrayBuffer(), {
      type: 'array',
      cellDates: false,
      cellFormula: false,
      cellHTML: false,
      cellNF: false,
      cellText: true,
    });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) throw new Error('Excel sheet not found');
    rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    }) as unknown[][];
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Excel file could not be read' },
      { status: 400 }
    );
  }

  if (rows.length > MAX_ROWS + 1) {
    return NextResponse.json({ error: `Excel can contain at most ${MAX_ROWS} data rows` }, { status: 400 });
  }
  const parsed = parseCertificateQrRows(rows);
  if (parsed.errors.length || parsed.rows.length === 0) {
    return NextResponse.json(
      { error: 'Excel validation failed', details: parsed.errors },
      { status: 400 }
    );
  }

  const certificateNumbers = parsed.rows.map((row) => row.certificateNumber);
  const { data: certificates, error } = await authResult.supabase
    .from('certificates')
    .select(
      'id,certificatenumber,fullname,coursename,organization_slug,qr_target_url,qr_scan_text,updated_at'
    )
    .eq('organization_slug', organizationSlug)
    .eq('coursename', courseName)
    .in('certificatenumber', certificateNumbers);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const certificateByNumber = new Map(
    (certificates || []).map((certificate) => [certificate.certificatenumber, certificate])
  );
  const previewRows = parsed.rows.map((row) => {
    const certificate = certificateByNumber.get(row.certificateNumber);
    if (!certificate) {
      return {
        status: 'not_found' as const,
        certificateNumber: row.certificateNumber,
        targetUrl: row.targetUrl,
        label: row.label,
      };
    }
    const unchanged =
      certificate.qr_target_url === row.targetUrl &&
      String(certificate.qr_scan_text || '') === row.label;
    return {
      status: unchanged ? ('unchanged' as const) : ('ready' as const),
      certificateId: Number(certificate.id),
      certificateNumber: certificate.certificatenumber,
      fullName: certificate.fullname,
      targetUrl: row.targetUrl,
      label: row.label,
      currentTargetUrl: certificate.qr_target_url || null,
      currentLabel: certificate.qr_scan_text || '',
      expectedUpdatedAt: certificate.updated_at,
    };
  });

  return NextResponse.json({
    organizationSlug,
    courseName,
    rows: previewRows,
    summary: {
      total: previewRows.length,
      ready: previewRows.filter((row) => row.status === 'ready').length,
      unchanged: previewRows.filter((row) => row.status === 'unchanged').length,
      notFound: previewRows.filter((row) => row.status === 'not_found').length,
    },
  });
}
