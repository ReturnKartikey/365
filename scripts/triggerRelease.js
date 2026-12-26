/**
 * Triggers the 365 daily release stored procedure on Supabase
 * and dispatches Expo push notifications for new releases.
 * Usage: node scripts/triggerRelease.js
 */
const fs = require('fs');
const path = require('path');

const EXPO_PUSH_TOKEN_REGEX = /^Expo(nent)?PushToken\[.+\]$/;

function loadEnvFiles() {
  const envPaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../.env'),
    path.resolve(__dirname, '../apps/admin/.env.local'),
    path.resolve(__dirname, '../apps/mobile/.env'),
  ];

  for (const p of envPaths) {
    if (fs.existsSync(p)) {
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
        if (match) {
          const key = match[1];
          let val = (match[2] || '').trim();
          if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
          if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
          if (!process.env[key]) process.env[key] = val;
        }
      }
    }
  }
}

async function triggerRelease() {
  loadEnvFiles();

  const supabaseUrl = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.EXPO_PUBLIC_SUPABASE_URL ||
    ''
  ).replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseUrl || !serviceKey) {
    console.error(
      'Error: SUPABASE_URL (or EXPO_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY must be set.'
    );
    process.exit(1);
  }

  console.log(`[365 Release] Triggering atomic daily release at ${supabaseUrl}...`);
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/execute_daily_release`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('[365 Release] RPC failed:', res.status, JSON.stringify(data, null, 2));
      process.exit(1);
    }

    console.log('[365 Release] Result:', JSON.stringify(data, null, 2));

    if (!data || !data.success) {
      console.error('[365 Release] Release did not succeed:', data);
      process.exit(1);
    }

    if (data.alreadyPublished) {
      console.log(
        `[365 Release] Song already published for today${data.dayNumber ? ` (Day ${data.dayNumber})` : ''}. Skipping push notification broadcast.`
      );
      return;
    }

    console.log(
      `[365 Release] Day ${data.dayNumber} published: ${data.song?.title || 'Unknown'} by ${data.song?.artist || 'Unknown'}`
    );

    if (!data.song) return;

    console.log('[365 Release] Querying registered push notification tokens...');
    const usersRes = await fetch(
      `${supabaseUrl}/rest/v1/users?select=id,push_tokens,notification_prefs`,
      {
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
      }
    );

    if (!usersRes.ok) {
      const errText = await usersRes.text();
      console.warn(`[365 Release] Failed to query push tokens (${usersRes.status}):`, errText);
      return;
    }

    const users = await usersRes.json();
    if (!Array.isArray(users)) return;

    const communityTokens = new Set();
    const submitterTokens = new Set();
    const submitterId = data.submitterId;
    let skippedInvalidTokens = 0;

    for (const u of users) {
      const rawTokens = Array.isArray(u.push_tokens) ? u.push_tokens : [];
      const validTokens = rawTokens.filter((t) => {
        const ok = typeof t === 'string' && EXPO_PUSH_TOKEN_REGEX.test(t) && !t.startsWith('ExponentPushToken[expo_');
        if (!ok) skippedInvalidTokens += 1;
        return ok;
      });
      if (!validTokens.length) continue;

      const prefs = u.notification_prefs || {};
      const dailySubscribed = prefs.dailyRelease !== false && prefs.daily_release !== false;
      const isSubmitter = Boolean(submitterId && u.id === submitterId);
      const songSubscribed = prefs.songSelected !== false && prefs.song_selected !== false;

      if (isSubmitter && songSubscribed) {
        for (const t of validTokens) submitterTokens.add(t);
      } else if (dailySubscribed) {
        for (const t of validTokens) communityTokens.add(t);
      }
    }

    if (skippedInvalidTokens > 0) {
      console.log(`[365 Release] Skipped ${skippedInvalidTokens} invalid/synthetic push token(s).`);
    }

    const dayLabel = data.dayNumber ? `Day ${data.dayNumber}` : 'Today';
    const artworkUrl = data.song.artworkUrl || data.song.albumArt;
    const messages = [];

    if (submitterTokens.size > 0) {
      const tokens = Array.from(submitterTokens);
      for (let i = 0; i < tokens.length; i += 90) {
        messages.push({
          to: tokens.slice(i, i + 90),
          title: "🎉 Your song was chosen as today's 365!",
          subtitle: 'Community Queue Selection',
          body: `"${data.song.title}" by ${data.song.artist} is now playing for the entire 365 community today.`,
          sound: 'default',
          channelId: 'song-selected',
          priority: 'high',
          data: {
            type: 'song_selected',
            dayNumber: data.dayNumber,
            songId: data.song.id,
            songTitle: data.song.title,
            artist: data.song.artist,
            artworkUrl,
          },
        });
      }
    }

    if (communityTokens.size > 0) {
      const tokens = Array.from(communityTokens);
      for (let i = 0; i < tokens.length; i += 90) {
        messages.push({
          to: tokens.slice(i, i + 90),
          title: '365',
          subtitle: `${dayLabel} has arrived • 7:00 PM IST`,
          body: `🎧 Today's 365 is here. ${data.song.title} — ${data.song.artist}`,
          sound: 'default',
          channelId: 'daily-release',
          priority: 'high',
          data: {
            type: 'daily_release',
            dayNumber: data.dayNumber,
            songId: data.song.id,
            songTitle: data.song.title,
            artist: data.song.artist,
            artworkUrl,
          },
        });
      }
    }

    console.log(
      `[365 Release] Sending to ${communityTokens.size} community token(s) and ${submitterTokens.size} submitter token(s).`
    );

    if (messages.length === 0) {
      console.log('[365 Release] No valid push tokens registered. Skipping Expo push call.');
      return;
    }

    const pushRes = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
    });

    const pushData = await pushRes.json();
    if (!pushRes.ok) {
      console.warn(`[365 Release] Expo Push API error (${pushRes.status}):`, JSON.stringify(pushData));
      return;
    }

    const tickets = Array.isArray(pushData?.data) ? pushData.data : [];
    const failedTickets = tickets.filter((t) => t?.status === 'error');
    if (failedTickets.length > 0) {
      console.warn(`[365 Release] ${failedTickets.length} Expo push ticket(s) failed:`, JSON.stringify(failedTickets));
    } else {
      console.log('[365 Release] Push broadcast delivered cleanly.');
    }
  } catch (err) {
    console.error('[365 Release] Error triggering release:', err);
    process.exit(1);
  }
}

triggerRelease();
