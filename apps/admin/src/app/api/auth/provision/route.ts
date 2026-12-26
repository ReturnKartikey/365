import { NextResponse } from 'next/server';
import { getAdminServiceClient } from '../../../../lib/supabase';

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': process.env.ADMIN_ALLOWED_ORIGIN || 'http://localhost:3001',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-secret',
    },
  });
}

/**
 * Secure Provisioning Endpoint (Dev & Local Seeding Only)
 * Strictly disabled in production. Gated by explicit ADMIN_PROVISION_SECRET.
 */
export async function POST(req: Request) {
  // 1. Strictly disabled in production
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json(
      { error: 'Not found: Provisioning endpoint is disabled in production.' },
      { status: 404 }
    );
  }

  try {
    const secretHeader = req.headers.get('x-admin-secret');
    const expectedSecret = process.env.ADMIN_PROVISION_SECRET;

    // Must be explicitly configured and match
    if (!expectedSecret || !secretHeader || secretHeader !== expectedSecret) {
      return NextResponse.json(
        { error: 'Unauthorized: Missing or invalid x-admin-secret header.' },
        { status: 401 }
      );
    }

    const body = await req.json();
    const email = body?.email;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return NextResponse.json(
        { error: 'A valid email address is required.' },
        { status: 400 }
      );
    }

    const adminClient = getAdminServiceClient();
    const cleanEmail = email.trim().toLowerCase();
    const local = (cleanEmail.split('@')[0] || 'listener').trim().toLowerCase();
    let nameWithoutTrailingNumbers = local.replace(/\d+$/, '');
    if (!nameWithoutTrailingNumbers || nameWithoutTrailingNumbers.length < 2) {
      nameWithoutTrailingNumbers = local;
    }
    const cleanUsername =
      nameWithoutTrailingNumbers.replace(/[^a-z0-9_]/g, '') ||
      local.replace(/[^a-z0-9_]/g, '') ||
      'listener';
    
    // Capitalize display name
    const parts = (nameWithoutTrailingNumbers || local).replace(/[._\-+]/g, ' ').trim().split(/\s+/);
    const cleanDisplayName = parts.filter(Boolean).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ') ||
      cleanUsername.charAt(0).toUpperCase() + cleanUsername.slice(1);

    const devPassword = `365Auth!${cleanUsername}`;

    // Check if user already exists (paginate through admin user list)
    let existing: any = null;
    for (let page = 1; page <= 20; page++) {
      const { data: listData, error: listErr } = await adminClient.auth.admin.listUsers({
        page,
        perPage: 100,
      });
      if (listErr) break;
      const match = listData?.users?.find((u) => u.email?.toLowerCase() === cleanEmail);
      if (match) {
        existing = match;
        break;
      }
      if (!listData?.users || listData.users.length < 100) break;
    }

    let userId: string;
    if (existing) {
      userId = existing.id;
      // Existing passwords are never reset via this endpoint to prevent account takeover
    } else {
      // Create new user with confirmed email
      const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
        email: cleanEmail,
        password: devPassword,
        email_confirm: true,
        user_metadata: {
          display_name: cleanDisplayName,
          username: cleanUsername,
        },
      });

      if (createErr) {
        return NextResponse.json(
          { error: createErr.message },
          { status: 500 }
        );
      }
      userId = created.user.id;
    }

    // Ensure public.users table row exists
    const { data: dbUser } = await adminClient
      .from('users')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (!dbUser) {
      const { error: insertErr } = await adminClient.from('users').insert({
        id: userId,
        email: cleanEmail,
        username: cleanUsername,
        display_name: cleanDisplayName,
        is_guest: false,
        is_banned: false,
        is_admin: false,
        notification_prefs: { dailyRelease: true, songSelected: true },
        push_tokens: [],
        stats: { songs_featured: 0, listening_streak: 1, total_submissions: 0 },
      });
      if (insertErr) {
        return NextResponse.json({ error: insertErr.message }, { status: 500 });
      }
    }

    return NextResponse.json(
      {
        success: true,
        user: {
          id: userId,
          email: cleanEmail,
          username: cleanUsername,
          displayName: cleanDisplayName,
        },
      },
      { status: 200 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Internal provisioning failure' },
      { status: 500 }
    );
  }
}
