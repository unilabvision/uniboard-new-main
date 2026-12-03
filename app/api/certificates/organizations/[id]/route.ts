import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireCertificatesCapability } from '@/app/lib/certificates/access';
import { resolveCertificateOrganizationSlugs } from '@/app/lib/certificates/organizationScope';
import {
  decodeCertOrgsFromNotes,
  mergeNotesWithCertOrgs,
} from '@/app/lib/moduleAccess/rbac';

type RouteContext = { params: Promise<{ id: string }> };

async function replaceOrganizationSlugInAccessNotes(
  supabase: SupabaseClient,
  previousSlug: string,
  nextSlug: string | null
) {
  const { data: rows, error } = await supabase
    .from('user_module_access')
    .select('id,notes')
    .eq('module_key', 'certificates')
    .eq('is_enabled', true);
  if (error) throw new Error(error.message);

  const updates = (rows || []).flatMap((row) => {
    const slugs = decodeCertOrgsFromNotes(row.notes);
    if (!slugs?.includes(previousSlug)) return [];
    const next = slugs.filter((slug) => slug !== previousSlug);
    if (nextSlug) next.push(nextSlug);
    return [
      supabase
        .from('user_module_access')
        .update({ notes: mergeNotesWithCertOrgs(row.notes, [...new Set(next)]) })
        .eq('id', row.id),
    ];
  });
  const results = await Promise.all(updates);
  const failed = results.find((result) => result.error);
  if (failed?.error) throw new Error(failed.error.message);
}

async function getScopedOrganization(
  id: number,
  authResult: Awaited<ReturnType<typeof requireCertificatesCapability>>
) {
  if (!authResult.supabase) return null;
  const allowedSlugs = await resolveCertificateOrganizationSlugs({
    supabase: authResult.supabase,
    clerkUserId: authResult.userId,
    isSuperAdmin: authResult.isSuperAdmin,
  });
  let query = authResult.supabase.from('organizations').select('id,slug').eq('id', id);
  if (allowedSlugs) query = query.in('slug', allowedSlugs);
  const { data } = await query.maybeSingle();
  return data;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const authResult = await requireCertificatesCapability('settings');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid organization id' }, { status: 400 });
  }
  const existing = await getScopedOrganization(id, authResult);
  if (!existing) {
    return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  // Slug is a relational key used by certificates, templates and access notes.
  // The settings UI treats it as immutable after creation.
  const slug = existing.slug;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 });
  }

  const { data, error } = await authResult.supabase
    .from('organizations')
    .update({
      slug,
      name,
      description: typeof input.description === 'string' ? input.description.trim() : '',
      website: typeof input.website === 'string' ? input.website.trim() : '',
      logo: typeof input.logo === 'string' ? input.logo.trim() : '',
      primary_color: typeof input.primary_color === 'string' ? input.primary_color : '#990000',
      secondary_color: typeof input.secondary_color === 'string' ? input.secondary_color : '#ffffff',
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('id,slug,name,description,logo,website,primary_color,secondary_color,created_at,updated_at')
    .single();
  if (error) {
    const status = error.code === '23505' ? 409 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
  return NextResponse.json({ organization: data });
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  const authResult = await requireCertificatesCapability('settings');
  if (authResult.error || !authResult.supabase) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid organization id' }, { status: 400 });
  }
  const existing = await getScopedOrganization(id, authResult);
  if (!existing) {
    return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
  }
  const { data, error } = await authResult.supabase
    .from('organizations')
    .delete()
    .eq('id', id)
    .select('id');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
  try {
    await replaceOrganizationSlugInAccessNotes(authResult.supabase, existing.slug, null);
  } catch (scopeError) {
    console.warn('Organization deleted but access notes could not be cleaned:', scopeError);
  }
  return NextResponse.json({ success: true });
}
