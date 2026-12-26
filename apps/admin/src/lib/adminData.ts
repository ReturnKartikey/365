import {
  DailySong,
  Submission,
  Report,
  AppConfig,
  Song,
  SpotifyProvider,
  CURATED_DAILY_SONGS,
} from '@365/core';
import { supabase, isSupabaseConfigured } from './supabase';

export interface AdminStats {
  totalUsers: number;
  queueSize: number;
  totalDailySongs: number;
  pendingReports: number;
}

const spotifyProvider = new SpotifyProvider({ enableFallback: true });

// In-memory cache for fast initial renders
let cachedDailySongs: DailySong[] = [...CURATED_DAILY_SONGS];
let cachedSubmissions: Submission[] = [];
let cachedReports: Report[] = [];
let cachedConfig: AppConfig = {
  releaseTime: '19:00',
  timezone: 'Asia/Kolkata',
  lastDayNumber: CURATED_DAILY_SONGS[0]?.dayNumber ?? 47,
  allowExplicit: false,
};
let cachedStats: AdminStats = {
  totalUsers: 0,
  queueSize: 0,
  totalDailySongs: CURATED_DAILY_SONGS.length,
  pendingReports: 0,
};

function mapDailySong(row: any): DailySong {
  return {
    id: row.id,
    date: row.date,
    dayNumber: row.day_number,
    songId: row.song_id,
    song: row.song,
    submitterId: row.submitter_id || 'usr_editorial',
    submitterUsername: row.submitter_username || '365editorial',
    submitterDisplayName: row.submitter_display_name || '365 Editorial',
    publishedAt: row.published_at,
    status: row.status,
  };
}

function mapSubmission(row: any): Submission {
  return {
    id: row.id,
    userId: row.user_id,
    songId: row.song_id,
    song: row.song,
    submitterUsername: row.submitter_username,
    submitterDisplayName: row.submitter_display_name,
    note: row.note || undefined,
    status: row.status,
    submittedAt: row.submitted_at,
    selectedDate: row.selected_date || undefined,
    rejectionReason: row.rejection_reason || undefined,
  };
}

function mapReport(row: any): Report {
  return {
    id: row.id,
    reporterId: row.reporter_id || 'anonymous',
    targetType: row.target_type,
    targetId: row.target_id,
    reason: row.reason,
    status: row.status,
    notes: row.notes || undefined,
    createdAt: row.created_at,
  };
}

async function postAdminMutation(payload: Record<string, any>): Promise<any> {
  const res = await fetch('/api/admin/mutate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON response
  }

  if (!res.ok) {
    throw new Error(data?.error || `Admin API error (HTTP ${res.status})`);
  }
  return data;
}

export const AdminDataService = {
  // Synchronous getters (return current in-memory cache)
  getStats(): AdminStats {
    return cachedStats;
  },

  getDailySongs(): DailySong[] {
    return cachedDailySongs;
  },

  getTodaySong(): DailySong | undefined {
    return cachedDailySongs.find((d) => d.status === 'published') || cachedDailySongs[0];
  },

  getSubmissions(): Submission[] {
    return cachedSubmissions;
  },

  getReports(): Report[] {
    return cachedReports;
  },

  getConfig(): AppConfig {
    return cachedConfig;
  },

  // Live Async Fetch Methods connected to Supabase
  async fetchStats(): Promise<AdminStats> {
    if (!isSupabaseConfigured) return cachedStats;

    try {
      const [usersRes, queueRes, songsRes, reportsRes] = await Promise.all([
        supabase.from('users').select('*', { count: 'exact', head: true }),
        supabase.from('submissions').select('*', { count: 'exact', head: true }).eq('status', 'queued'),
        supabase.from('daily_songs').select('*', { count: 'exact', head: true }),
        supabase.from('reports').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
      ]);

      cachedStats = {
        totalUsers: usersRes.count ?? 0,
        queueSize: queueRes.count ?? 0,
        totalDailySongs: songsRes.count ?? cachedDailySongs.length,
        pendingReports: reportsRes.count ?? 0,
      };
      return cachedStats;
    } catch (e) {
      console.warn('[AdminDataService] fetchStats error:', e);
      return cachedStats;
    }
  },

  async fetchDailySongs(): Promise<DailySong[]> {
    if (!isSupabaseConfigured) return cachedDailySongs;

    try {
      const { data, error } = await supabase
        .from('daily_songs')
        .select('*')
        .order('date', { ascending: false });

      if (data && !error && data.length > 0) {
        cachedDailySongs = data.map(mapDailySong);
      }
      return cachedDailySongs;
    } catch (e) {
      console.warn('[AdminDataService] fetchDailySongs error:', e);
      return cachedDailySongs;
    }
  },

  async fetchTodaySong(): Promise<DailySong | undefined> {
    if (!isSupabaseConfigured) return this.getTodaySong();

    try {
      const { data, error } = await supabase
        .from('daily_songs')
        .select('*')
        .eq('status', 'published')
        .order('date', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (data && !error) {
        return mapDailySong(data);
      }
    } catch (e) {
      console.warn('[AdminDataService] fetchTodaySong error:', e);
    }
    return this.getTodaySong();
  },

  async fetchSubmissions(): Promise<Submission[]> {
    if (!isSupabaseConfigured) return cachedSubmissions;

    try {
      const { data, error } = await supabase
        .from('submissions')
        .select('*')
        .order('submitted_at', { ascending: false });

      if (data && !error) {
        cachedSubmissions = data.map(mapSubmission);
      }
      return cachedSubmissions;
    } catch (e) {
      console.warn('[AdminDataService] fetchSubmissions error:', e);
      return cachedSubmissions;
    }
  },

  async fetchReports(): Promise<Report[]> {
    if (!isSupabaseConfigured) return cachedReports;

    try {
      const { data, error } = await supabase
        .from('reports')
        .select('*')
        .order('created_at', { ascending: false });

      if (data && !error) {
        cachedReports = data.map(mapReport);
      }
      return cachedReports;
    } catch (e) {
      console.warn('[AdminDataService] fetchReports error:', e);
      return cachedReports;
    }
  },

  async fetchConfig(): Promise<AppConfig> {
    if (!isSupabaseConfigured) return cachedConfig;

    try {
      const { data, error } = await supabase
        .from('config')
        .select('*')
        .eq('id', 'app')
        .maybeSingle();

      if (data && !error) {
        cachedConfig = {
          releaseTime: data.release_time || '19:00',
          timezone: data.timezone || 'Asia/Kolkata',
          lastDayNumber: data.last_day_number ?? cachedConfig.lastDayNumber,
          allowExplicit: Boolean(data.allow_explicit),
        };
      }
      return cachedConfig;
    } catch (e) {
      console.warn('[AdminDataService] fetchConfig error:', e);
      return cachedConfig;
    }
  },

  async updateConfig(config: Partial<AppConfig>): Promise<AppConfig> {
    if (isSupabaseConfigured) {
      const data = await postAdminMutation({
        action: 'update_config',
        releaseTime: config.releaseTime,
        timezone: config.timezone,
        allowExplicit: config.allowExplicit,
      });

      if (data?.config) {
        cachedConfig = {
          releaseTime: data.config.release_time || cachedConfig.releaseTime,
          timezone: data.config.timezone || cachedConfig.timezone,
          lastDayNumber: data.config.last_day_number ?? cachedConfig.lastDayNumber,
          allowExplicit: Boolean(data.config.allow_explicit),
        };
        return { ...cachedConfig };
      }
    }

    cachedConfig = { ...cachedConfig, ...config };
    return { ...cachedConfig };
  },

  async scheduleSongForDate(
    date: string,
    song: Song,
    submitter: { id: string; username: string; displayName?: string },
    submissionId?: string
  ): Promise<DailySong> {
    if (isSupabaseConfigured) {
      const data = await postAdminMutation({
        action: 'schedule_song',
        date,
        song,
        submitter,
        submissionId,
      });

      if (data?.dailySong) {
        const mapped = mapDailySong(data.dailySong);
        const existingIndex = cachedDailySongs.findIndex((d) => d.date === date);
        if (existingIndex >= 0) {
          cachedDailySongs[existingIndex] = mapped;
        } else {
          cachedDailySongs.unshift(mapped);
        }
        return mapped;
      }
    }

    const existingIndex = cachedDailySongs.findIndex((d) => d.date === date);
    const maxDay = cachedDailySongs.reduce((m, d) => Math.max(m, d.dayNumber), cachedConfig.lastDayNumber);
    const dayNumber = existingIndex >= 0 ? cachedDailySongs[existingIndex].dayNumber : maxDay + 1;

    const newDaily: DailySong = {
      id: date,
      date,
      dayNumber,
      songId: song.id,
      song,
      submitterId: submitter.id,
      submitterUsername: submitter.username,
      submitterDisplayName: submitter.displayName || submitter.username,
      publishedAt: null,
      status: 'scheduled',
    };

    if (existingIndex >= 0) {
      cachedDailySongs[existingIndex] = newDaily;
    } else {
      cachedDailySongs.unshift(newDaily);
    }

    return newDaily;
  },

  async removeSubmission(submissionId: string, reason?: string): Promise<void> {
    if (isSupabaseConfigured) {
      await postAdminMutation({
        action: 'remove_submission',
        submissionId,
        reason,
      });
    }

    const sub = cachedSubmissions.find((s) => s.id === submissionId);
    if (sub) {
      sub.status = 'removed';
      sub.rejectionReason = reason || 'Removed by moderator';
    }
  },

  async resolveReport(reportId: string, action: 'dismissed' | 'resolved', notes?: string): Promise<void> {
    if (isSupabaseConfigured) {
      await postAdminMutation({
        action: 'resolve_report',
        reportId,
        status: action,
        notes,
      });
    }

    const rep = cachedReports.find((r) => r.id === reportId);
    if (rep) {
      rep.status = action;
      rep.notes = notes;
    }
  },

  async banUser(userId: string): Promise<void> {
    if (isSupabaseConfigured) {
      await postAdminMutation({
        action: 'ban_user',
        userId,
      });
    }

    cachedSubmissions.forEach((sub) => {
      if (sub.userId === userId && sub.status === 'queued') {
        sub.status = 'rejected';
        sub.rejectionReason = 'User account suspended for policy violation';
      }
    });
  },

  /**
   * Triggers the atomic daily release stored procedure in Supabase.
   * If a target date is not provided, defaults to today in IST.
   */
  async triggerManualRelease(targetDate?: string): Promise<{
    success: boolean;
    alreadyPublished?: boolean;
    song?: any;
    message: string;
  }> {
    if (isSupabaseConfigured) {
      try {
        const res = await fetch('/api/notifications/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetDate: targetDate || null }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Server error (HTTP ${res.status})`);
        }

        await Promise.all([this.fetchStats(), this.fetchDailySongs()]);

        return {
          success: data?.success ?? true,
          alreadyPublished: data?.release?.alreadyPublished ?? false,
          song: data?.release?.song,
          message: data?.message || 'Daily release executed successfully with push notifications.',
        };
      } catch (e: any) {
        console.error('[AdminDataService] triggerManualRelease error:', e);
        return {
          success: false,
          message: e?.message || 'Failed to trigger manual release on Supabase.',
        };
      }
    }

    return {
      success: true,
      message: 'Demo mode: manual release simulated.',
    };
  },

  async searchCatalog(query: string): Promise<Song[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    try {
      const res = await fetch(`/api/spotify/search?q=${encodeURIComponent(trimmed)}&limit=20`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
          return data.tracks;
        }
      }
    } catch (e) {
      console.warn('[AdminDataService] Server search proxy unavailable, falling back:', e);
    }

    return spotifyProvider.searchTracks(trimmed);
  },
};
