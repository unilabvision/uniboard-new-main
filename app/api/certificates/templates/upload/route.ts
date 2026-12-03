import { NextRequest, NextResponse } from 'next/server';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import { IMMUTABLE_ASSET_CACHE_SECONDS } from '@/app/lib/storage/cachePolicy';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
]);
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
};

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesCapability('templates');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json(
      { error: authResult.error || 'Unauthorized' },
      { status: authResult.status }
    );
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'File is required' }, { status: 400 });
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    return NextResponse.json({ error: 'Unsupported image format' }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: 'File must be between 1 byte and 10 MB' }, { status: 400 });
  }

  const extension = EXTENSIONS[file.type];
  const safeUser = (authResult.userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeUser}_${Date.now()}_${crypto.randomUUID()}.${extension}`;
  const filePath = `certificate-templates/${fileName}`;
  const bytes = new Uint8Array(await file.arrayBuffer());

  const { error } = await authResult.supabase.storage
    .from('myunilab')
    .upload(filePath, bytes, {
      cacheControl: IMMUTABLE_ASSET_CACHE_SECONDS,
      contentType: file.type,
      upsert: false,
    });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { data } = authResult.supabase.storage.from('myunilab').getPublicUrl(filePath);
  if (!data.publicUrl) {
    await authResult.supabase.storage.from('myunilab').remove([filePath]);
    return NextResponse.json({ error: 'Public URL could not be created' }, { status: 500 });
  }

  return NextResponse.json({ url: data.publicUrl, path: filePath });
}
