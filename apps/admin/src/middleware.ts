import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const pathname = request.nextUrl.pathname;
  const isAdminApi = pathname.startsWith('/api/admin/');

  // 1. Public path exemptions
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon.ico') ||
    pathname === '/login' ||
    (pathname.startsWith('/api/') && !isAdminApi)
  ) {
    // If authenticated admin visits /login, redirect to dashboard overview
    if (pathname === '/login' && supabaseUrl && supabaseAnonKey) {
      try {
        const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
          cookies: {
            getAll() {
              return request.cookies.getAll();
            },
            setAll(cookiesToSet) {
              cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
              response = NextResponse.next({ request });
              cookiesToSet.forEach(({ name, value, options }) =>
                response.cookies.set(name, value, options)
              );
            },
          },
        });

        const { data: { user } } = await supabase.auth.getUser();
        if (user && user.app_metadata?.is_admin) {
          return NextResponse.redirect(new URL('/', request.url));
        }
      } catch {
        // Supabase unreachable — allow /login to render normally
      }
    }

    return response;
  }

  // 2. Ensure Supabase is configured before attempting auth check
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isAdminApi) {
      return NextResponse.json(
        { error: 'Server misconfigured: Supabase environment variables missing.' },
        { status: 503 }
      );
    }
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('error', 'unconfigured');
    return NextResponse.redirect(loginUrl);
  }

  // 3. Protected admin routes (/ , /queue, /schedule, /reports, /config, /api/admin/*)
  let user: any = null;
  try {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });

    const authResult = await supabase.auth.getUser();
    user = authResult.data.user;
  } catch {
    if (isAdminApi) {
      return NextResponse.json(
        { error: 'Authentication service temporarily unavailable.' },
        { status: 503 }
      );
    }
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('error', 'unavailable');
    return NextResponse.redirect(loginUrl);
  }

  if (!user) {
    if (isAdminApi) {
      return NextResponse.json(
        { error: 'Unauthorized: Curator authentication required.' },
        { status: 401 }
      );
    }
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname);
    return NextResponse.redirect(loginUrl);
  }

  // 4. Verify user has verified admin claims
  const isAdmin = Boolean(user.app_metadata?.is_admin);
  if (!isAdmin) {
    if (isAdminApi) {
      return NextResponse.json(
        { error: 'Forbidden: Administrator privileges required.' },
        { status: 403 }
      );
    }
    const unauthorizedUrl = new URL('/login', request.url);
    unauthorizedUrl.searchParams.set('error', 'unauthorized');
    return NextResponse.redirect(unauthorizedUrl);
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
};
