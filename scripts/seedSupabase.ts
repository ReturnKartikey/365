import { CURATED_DAILY_SONGS } from '@365/core';
import * as fs from 'fs';
import * as path from 'path';

function loadEnv() {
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

function getTodayIstDateString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

loadEnv();

const supabaseUrl = (
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.EXPO_PUBLIC_SUPABASE_URL ||
  ''
).replace(/\/+$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!supabaseUrl || !serviceKey) {
  throw new Error('SUPABASE_URL (or EXPO_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY are required.');
}

async function main() {
  console.log(`[SeedSupabase] Connecting to Supabase at: ${supabaseUrl}`);

  const headers: Record<string, string> = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates',
  };

  // 1. Clear out dummy placeholder records from editorial_fallback_pool
  console.log('[SeedSupabase] Removing dummy placeholder records from editorial_fallback_pool...');
  const delRes = await fetch(`${supabaseUrl}/rest/v1/editorial_fallback_pool?id=in.(fallback_01,fallback_02)`, {
    method: 'DELETE',
    headers,
  });
  if (!delRes.ok) {
    console.warn('[SeedSupabase] Placeholder cleanup note:', await delRes.text());
  }

  // 2. Seed curated songs into editorial_fallback_pool
  console.log(`[SeedSupabase] Seeding ${CURATED_DAILY_SONGS.length} curated songs into editorial_fallback_pool...`);
  const poolRecords = CURATED_DAILY_SONGS.map((dailySong) => ({
    id: `fallback_${dailySong.song.providerSongId}`,
    song: dailySong.song,
    used: false,
    last_used_date: null,
  }));

  const poolRes = await fetch(`${supabaseUrl}/rest/v1/editorial_fallback_pool`, {
    method: 'POST',
    headers,
    body: JSON.stringify(poolRecords),
  });

  if (!poolRes.ok) {
    throw new Error(`Failed to seed editorial_fallback_pool: ${await poolRes.text()}`);
  }
  console.log(`[SeedSupabase] Seeded ${poolRecords.length} songs into editorial_fallback_pool.`);

  // 3. Seed daily_songs archive anchored to today in IST
  const todayStr = getTodayIstDateString();
  const baseDate = new Date(`${todayStr}T12:00:00Z`);
  const targetDay = CURATED_DAILY_SONGS.length;

  console.log(`[SeedSupabase] Seeding ${CURATED_DAILY_SONGS.length} daily_songs ending on ${todayStr} (Day ${targetDay})...`);
  const dailySongRecords = CURATED_DAILY_SONGS.map((curated, idx) => {
    const dayNumber = targetDay - idx;
    const dateObj = new Date(baseDate);
    dateObj.setUTCDate(baseDate.getUTCDate() - idx);
    const dateStr = dateObj.toISOString().split('T')[0];

    return {
      id: dateStr,
      date: dateStr,
      day_number: dayNumber,
      song_id: curated.song.id,
      song: curated.song,
      submitter_id: null,
      submitter_username: curated.submitterUsername || '365editorial',
      submitter_display_name: curated.submitterDisplayName || '365 Editorial',
      status: 'published',
      published_at: `${dateStr}T13:30:00Z`,
      like_count: Math.floor(10 + Math.random() * 45),
    };
  });

  const dailyRes = await fetch(`${supabaseUrl}/rest/v1/daily_songs`, {
    method: 'POST',
    headers,
    body: JSON.stringify(dailySongRecords),
  });

  if (!dailyRes.ok) {
    throw new Error(`Failed to upsert daily_songs: ${await dailyRes.text()}`);
  }
  console.log(
    `[SeedSupabase] Seeded ${dailySongRecords.length} daily_songs (Day ${targetDay} down to Day 1).`
  );

  // 4. Update config table
  const configRes = await fetch(`${supabaseUrl}/rest/v1/config?id=eq.app`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      last_day_number: targetDay,
      updated_at: new Date().toISOString(),
    }),
  });

  if (!configRes.ok) {
    console.warn('[SeedSupabase] Config update note:', await configRes.text());
  } else {
    console.log(`[SeedSupabase] Config table updated (last_day_number=${targetDay}).`);
  }

  console.log('[SeedSupabase] Seeding completed successfully!');
}

main().catch((e) => {
  console.error('[SeedSupabase] Fatal error:', e);
  process.exit(1);
});
