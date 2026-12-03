import { NextRequest, NextResponse } from 'next/server';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/svg+xml', 'image/webp']);
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
};

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesCapability('settings');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  const slugValue = formData?.get('slug');
  const slug = typeof slugValue === 'string' ? slugValue.trim() : '';
  if (!(file instanceof File) || !/^[a-z0-9-]+$/.test(slug)) {
    return NextResponse.json({ error: 'Valid file and slug are required' }, { status: 400 });
  }
  if (!ALLOWED_TYPES.has(file.type) || file.size <= 0 || file.size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: 'Logo must be a supported image up to 5 MB' }, { status: 400 });
  }
  const path = `organization-logos/${slug}/${Date.now()}_${crypto.randomUUID()}.${EXTENSIONS[file.type]}`;
  const { error } = await authResult.supabase.storage
    .from('myunilab')
    .upload(path, new Uint8Array(await file.arrayBuffer()), {
      contentType: file.type,
      cacheControl: '31536000',
      upsert: false,
    });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const { data } = authResult.supabase.storage.from('myunilab').getPublicUrl(path);
  return NextResponse.json({ url: data.publicUrl, path });
}
