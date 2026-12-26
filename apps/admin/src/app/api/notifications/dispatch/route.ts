import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { getAdminServiceClient, supabaseUrl, supabaseAnonKey } from '../../../../lib/supabase';
import { PushDispatcher } from '../../../../lib/pushDispatcher';

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': process.env.ADMIN_ALLOWED_ORIGIN || 'http://localhost:3001',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}

/**
 * Validates whether the incoming request is authorized:
 * 1. Has valid Bearer token matching CRON_SECRET (for pg_cron / scheduled GitHub Action)
 * 2. OR has verified admin session cookies (user.app_metadata.is_admin === true)
 */
async function isAuthorizedCaller(req: NextRequest): Promise<boolean> {
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret && token === cronSecret) {
      return true;
    }
  }

  if (!supabaseUrl || !supabaseAnonKey) return false;

  try {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll() {},
      },
    });
    const { data: { user } } = await supabase.auth.getUser();
    if (user && user.app_metadata?.is_admin) {
      return true;
    }
  } catch {
    // Session validation failed
  }

  return false;
}

/**
 * Gated endpoint to trigger daily release execution and dispatch push notifications.
 * Gated by CRON_SECRET or verified admin session.
 */
export async function POST(req: NextRequest) {
  const isAuthorized = await isAuthorizedCaller(req);
  if (!isAuthorized) {
    return NextResponse.json(
      { error: 'Unauthorized: Valid CRON_SECRET Bearer token or active Curator session required.' },
      { status: 401 }
    );
  }

  try {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      // Empty body is acceptable
    }

    const targetDate = body?.targetDate || null;
    const adminClient = getAdminServiceClient();

    // 1. Execute atomic daily release stored procedure
    const { data: releaseData, error: releaseErr } = await adminClient.rpc(
      'execute_daily_release',
      { p_target_date: targetDate }
    );

    if (releaseErr) {
      console.error('[API Notification Dispatch] execute_daily_release RPC error:', releaseErr);
      return NextResponse.json(
        { error: releaseErr.message || 'Failed to execute daily release RPC' },
        { status: 500 }
      );
    }

    let pushResult: {
      communityTokensSent: number;
      submitterNotified: boolean;
      errors?: string[];
    } = {
      communityTokensSent: 0,
      submitterNotified: false,
    };

    // 2. Dispatch push notifications ONLY if newly published (never duplicate!)
    if (releaseData?.success && !releaseData?.alreadyPublished && releaseData?.song) {
      const pushRes = await PushDispatcher.dispatchDailyRelease({
        dayNumber: releaseData.dayNumber,
        song: {
          ...releaseData.song,
          artworkUrl: releaseData.song.artworkUrl || releaseData.song.albumArt,
        },
        submitterId: releaseData.submitterId || null,
        submitterUsername: releaseData.submitterUsername || null,
      });

      pushResult = {
        communityTokensSent: pushRes.communityTokensSent,
        submitterNotified: pushRes.submitterNotified,
        errors: pushRes.errors,
      };
    }

    return NextResponse.json(
      {
        success: true,
        release: releaseData,
        push: pushResult,
        message: releaseData?.alreadyPublished
          ? 'Song was already published today. Push dispatch skipped.'
          : pushResult.errors?.length
          ? `Release executed for Day ${releaseData?.dayNumber}, with push warning: ${pushResult.errors[0]}`
          : `Release executed for Day ${releaseData?.dayNumber}. Sent to ${pushResult.communityTokensSent} listener(s).`,
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('[API Notification Dispatch] Exception:', err);
    return NextResponse.json(
      { error: err?.message || 'Server error dispatching notifications' },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json(
    {
      status: 'active',
      ritualTime: '19:00 IST',
      description: '365 Daily Release & Push Notification Dispatch Endpoint (Authenticated)',
    },
    { status: 200 }
  );
}
