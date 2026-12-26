import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { getAdminServiceClient, supabaseUrl, supabaseAnonKey } from '../../../../lib/supabase';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALID_REPORT_STATUSES = new Set(['pending', 'reviewed', 'dismissed', 'resolved']);

function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Privileged Admin Mutation Handler
 * Executes moderation, queue pruning, user banning, config updates, and scheduling
 * using server-side elevated Service Role privileges.
 * Gated by strict session validation (user.app_metadata.is_admin === true).
 */
export async function POST(req: NextRequest) {
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.json(
      { error: 'Supabase environment variables are not configured on the server.' },
      { status: 503 }
    );
  }

  // 1. Authenticate curator session via SSR cookies
  const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return req.cookies.getAll();
      },
      setAll() {},
    },
  });

  const {
    data: { user },
  } = await supabaseAuth.auth.getUser();

  if (!user || !user.app_metadata?.is_admin) {
    return NextResponse.json(
      { error: 'Unauthorized: Verified curator credentials required.' },
      { status: 401 }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const adminClient = getAdminServiceClient();
  const { action } = body || {};

  try {
    switch (action) {
      case 'remove_submission': {
        const { submissionId, reason } = body;
        if (!submissionId || typeof submissionId !== 'string') {
          return NextResponse.json({ error: 'submissionId is required.' }, { status: 400 });
        }

        const { error } = await adminClient
          .from('submissions')
          .update({
            status: 'removed',
            rejection_reason: reason || 'Removed by moderator',
          })
          .eq('id', submissionId);

        if (error) throw error;
        return NextResponse.json({ success: true });
      }

      case 'resolve_report': {
        const { reportId, status, notes } = body;
        if (!reportId || typeof reportId !== 'string') {
          return NextResponse.json({ error: 'reportId is required.' }, { status: 400 });
        }
        if (!VALID_REPORT_STATUSES.has(status)) {
          return NextResponse.json({ error: `Invalid report status: ${status}` }, { status: 400 });
        }

        const { error } = await adminClient
          .from('reports')
          .update({
            status,
            notes: typeof notes === 'string' ? notes : null,
          })
          .eq('id', reportId);

        if (error) throw error;
        return NextResponse.json({ success: true });
      }

      case 'ban_user': {
        const { userId } = body;
        if (!userId || typeof userId !== 'string' || !UUID_REGEX.test(userId)) {
          return NextResponse.json({ error: 'A valid userId UUID is required.' }, { status: 400 });
        }

        const { error: banErr } = await adminClient
          .from('users')
          .update({ is_banned: true })
          .eq('id', userId);

        if (banErr) throw banErr;

        const { error: subErr } = await adminClient
          .from('submissions')
          .update({
            status: 'rejected',
            rejection_reason: 'User account suspended for policy violation',
          })
          .eq('user_id', userId)
          .eq('status', 'queued');

        if (subErr) throw subErr;
        return NextResponse.json({ success: true });
      }

      case 'schedule_song': {
        const { date, song, submitter, submissionId } = body;
        if (!date || typeof date !== 'string' || !DATE_REGEX.test(date)) {
          return NextResponse.json({ error: 'Valid target date (YYYY-MM-DD) is required.' }, { status: 400 });
        }
        if (!song || typeof song !== 'object' || !song.id || !song.title) {
          return NextResponse.json({ error: 'Valid song object with id and title is required.' }, { status: 400 });
        }

        // Compute day_number server-side to avoid UNIQUE constraint collisions
        const { data: existingRow } = await adminClient
          .from('daily_songs')
          .select('day_number, status')
          .eq('date', date)
          .maybeSingle();

        let dayNumber: number;
        if (existingRow?.day_number) {
          dayNumber = existingRow.day_number;
        } else {
          const [maxDayRes, configRes] = await Promise.all([
            adminClient
              .from('daily_songs')
              .select('day_number')
              .order('day_number', { ascending: false })
              .limit(1)
              .maybeSingle(),
            adminClient
              .from('config')
              .select('last_day_number')
              .eq('id', 'app')
              .maybeSingle(),
          ]);

          const maxExistingDay = Math.max(
            maxDayRes.data?.day_number ?? 0,
            configRes.data?.last_day_number ?? 0
          );
          dayNumber = maxExistingDay + 1;
        }

        const rawSubmitterId = submitter?.id;
        const submitterId =
          typeof rawSubmitterId === 'string' && UUID_REGEX.test(rawSubmitterId)
            ? rawSubmitterId
            : null;
        const submitterUsername =
          typeof submitter?.username === 'string' && submitter.username.trim()
            ? submitter.username.trim()
            : '365editorial';
        const submitterDisplayName =
          typeof submitter?.displayName === 'string' && submitter.displayName.trim()
            ? submitter.displayName.trim()
            : submitterUsername === '365editorial'
            ? '365 Editorial'
            : submitterUsername;

        const { data: savedRow, error: schedErr } = await adminClient
          .from('daily_songs')
          .upsert({
            id: date,
            date,
            day_number: dayNumber,
            song_id: song.id,
            song,
            submitter_id: submitterId,
            submitter_username: submitterUsername,
            submitter_display_name: submitterDisplayName,
            status: existingRow?.status === 'published' ? 'published' : 'scheduled',
            published_at: existingRow?.status === 'published' ? new Date().toISOString() : null,
          })
          .select('*')
          .single();

        if (schedErr) throw schedErr;

        if (submissionId && typeof submissionId === 'string') {
          const { error: markErr } = await adminClient
            .from('submissions')
            .update({ status: 'selected', selected_date: date })
            .eq('id', submissionId);
          if (markErr) throw markErr;
        } else {
          await adminClient
            .from('submissions')
            .update({ status: 'selected', selected_date: date })
            .eq('song_id', song.id)
            .eq('status', 'queued');
        }

        return NextResponse.json({ success: true, dailySong: savedRow });
      }

      case 'update_config': {
        const { releaseTime, timezone, allowExplicit } = body;
        const patch: Record<string, any> = {
          updated_at: new Date().toISOString(),
        };

        if (releaseTime !== undefined) {
          if (typeof releaseTime !== 'string' || !TIME_REGEX.test(releaseTime)) {
            return NextResponse.json({ error: 'releaseTime must be in 24h HH:MM format.' }, { status: 400 });
          }
          patch.release_time = releaseTime;
        }

        if (timezone !== undefined) {
          if (typeof timezone !== 'string' || !isValidTimezone(timezone)) {
            return NextResponse.json({ error: `Invalid IANA timezone: ${timezone}` }, { status: 400 });
          }
          patch.timezone = timezone;
        }

        if (typeof allowExplicit === 'boolean') {
          patch.allow_explicit = allowExplicit;
        }

        const { data: updated, error: cfgErr } = await adminClient
          .from('config')
          .update(patch)
          .eq('id', 'app')
          .select('*')
          .single();

        if (cfgErr) throw cfgErr;
        return NextResponse.json({ success: true, config: updated });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (err: any) {
    console.error(`[Admin Mutate API Error] action=${action}:`, err);
    return NextResponse.json(
      { error: err?.message || 'Operation failed' },
      { status: 500 }
    );
  }
}
