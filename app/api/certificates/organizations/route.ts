import { NextRequest } from 'next/server';
import {
  requireCertificatesCapability,
  requireCertificatesModuleUser,
} from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';
import { mergeNotesWithCertOrgs } from '@/app/lib/moduleAccess/rbac';

export async function GET() {
  const authResult = await requireCertificatesModuleUser();
  if (authResult.error || !authResult.supabase) {
    return Response.json({ error: authResult.error }, { status: authResult.status });
  }

  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  if (allowedSlugs && allowedSlugs.length === 0) {
    return Response.json({ organizations: [] });
  }

  let query = authResult.supabase
    .from('organizations')
    .select('id,slug,name,description,logo,website,primary_color,secondary_color,abbreviation,created_at,updated_at')
    .order('name', { ascending: true });
  if (allowedSlugs) query = query.in('slug', allowedSlugs);
  const { data, error } = await query;

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ organizations: data || [] });
}

export async function POST(request: NextRequest) {
  const authResult = await requireCertificatesCapability('settings');
  if (authResult.error || !authResult.supabase) {
    return Response.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || !/^[a-z0-9-]+$/.test(slug)) {
    return Response.json({ error: 'Valid name and slug are required' }, { status: 400 });
  }

  const now = new Date().toISOString();
  const { data, error } = await authResult.supabase
    .from('organizations')
    .insert({
      slug,
      name,
      description: typeof input.description === 'string' ? input.description.trim() : '',
      website: typeof input.website === 'string' ? input.website.trim() : '',
      logo: typeof input.logo === 'string' ? input.logo.trim() : '',
      primary_color: typeof input.primary_color === 'string' ? input.primary_color : '#990000',
      secondary_color: typeof input.secondary_color === 'string' ? input.secondary_color : '#ffffff',
      created_at: now,
      updated_at: now,
    })
    .select('id,slug,name,description,logo,website,primary_color,secondary_color,created_at,updated_at')
    .single();
  if (error) {
    const status = error.code === '23505' ? 409 : 500;
    return Response.json({ error: error.message }, { status });
  }

  // A non-super-admin who creates their first organization must immediately
  // receive scope for it; otherwise the next list/edit request hides the row.
  if (!authResult.isSuperAdmin && authResult.userId) {
    const existingSlugs =
      (await resolveCertificateOrganizationSlugs({
        supabase: authResult.supabase,
        clerkUserId: authResult.userId,
        isSuperAdmin: false,
      })) || [];
    const { data: accessRow, error: accessLoadError } = await authResult.supabase
      .from('user_module_access')
      .select('id,notes')
      .eq('clerk_user_id', authResult.userId)
      .eq('module_key', 'certificates')
      .eq('is_enabled', true)
      .limit(1)
      .maybeSingle();
    if (accessLoadError || !accessRow) {
      await authResult.supabase.from('organizations').delete().eq('id', data.id);
      return Response.json(
        { error: accessLoadError?.message || 'Certificate access row not found' },
        { status: 500 }
      );
    }
    const { error: accessUpdateError } = await authResult.supabase
      .from('user_module_access')
      .update({ notes: mergeNotesWithCertOrgs(accessRow.notes, [...existingSlugs, slug]) })
      .eq('id', accessRow.id);
    if (accessUpdateError) {
      await authResult.supabase.from('organizations').delete().eq('id', data.id);
      return Response.json({ error: accessUpdateError.message }, { status: 500 });
    }
  }
  return Response.json({ organization: data }, { status: 201 });
}
