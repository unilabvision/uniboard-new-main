import { NextRequest, NextResponse } from 'next/server';
import { requireInfluencerUser } from '@/app/lib/influencer/access';
import { getLearningAdminClient } from '@/app/lib/supabase/adminDatabases.server';

export async function GET() {
  try {
    const access = await requireInfluencerUser('docs');
    if (access.error) return NextResponse.json({ error: access.error }, { status: access.status });
    const { data, error } = await getLearningAdminClient()
      .from('myuni_documents').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return NextResponse.json({ documents: data || [] });
  } catch (error) {
    console.error('Influencer documents error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Documents could not be loaded' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const access = await requireInfluencerUser('docs');
    if (access.error) return NextResponse.json({ error: access.error }, { status: access.status });
    const { id } = await request.json();
    if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Document id required' }, { status: 400 });
    const db = getLearningAdminClient();
    const { data: document, error: readError } = await db.from('myuni_documents').select('downloads').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!document) return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    const { error } = await db.from('myuni_documents').update({ downloads: (Number(document.downloads) || 0) + 1 }).eq('id', id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Influencer document download error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Download could not be recorded' }, { status: 500 });
  }
}
