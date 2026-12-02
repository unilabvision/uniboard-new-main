import { NextRequest, NextResponse } from 'next/server';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import {
  CERTIFICATE_ISSUANCE_TABLE,
  type CertificateIssuanceKind,
  type CertificateIssuanceStatus,
} from '@/app/lib/certificates/issuance';
import {
  resolveLatestEventForIssuance,
} from '@/app/lib/certificates/syncIssuanceQueue';

export async function GET(request: NextRequest) {
  const authResult = await requireCertificatesCapability('issuance');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const { searchParams } = request.nextUrl;
  const kind = searchParams.get('kind') as CertificateIssuanceKind | null;
  const status = searchParams.get('status') as CertificateIssuanceStatus | null;
  let latestEvent: Awaited<ReturnType<typeof resolveLatestEventForIssuance>> = null;

  if (kind === 'event_participation') {
    try {
      latestEvent = await resolveLatestEventForIssuance();
    } catch (err) {
      console.error('Issuance latest event resolve warning:', err);
    }
  }

  let query = authResult.supabase
    .from(CERTIFICATE_ISSUANCE_TABLE)
    .select(
      'id,created_at,updated_at,kind,status,eligible_at,recipient_name,recipient_email,source_type,source_id,event_id,event_name,course_id,course_name,order_id,certificate_title,locale,issued_certificate_id,issued_certificatenumber,issued_at,email_sent_at,error',
      { count: 'exact' }
    )
    .order('eligible_at', { ascending: false })
    .limit(500);

  if (kind === 'event_participation' || kind === 'course_achievement') {
    query = query.eq('kind', kind);
  }
  if (kind === 'event_participation' && latestEvent?.id) {
    query = query.eq('event_id', latestEvent.id);
  }
  if (status) {
    query = query.eq('status', status);
  } else {
    query = query.in('status', ['ready', 'pending', 'failed']);
  }

  const { data, error, count } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    items: data ?? [],
    total: count ?? 0,
    latestEvent,
  });
}
