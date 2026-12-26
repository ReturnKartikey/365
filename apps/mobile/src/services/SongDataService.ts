import { Platform } from 'react-native';
import Constants from 'expo-constants';
import type {
  DailySong,
  Song,
  Submission,
  UserProfile,
  Report,
} from '@365/core';
import {
  SpotifyProvider,
  validateSubmissionEligibility,
  CURATED_DAILY_SONGS,
  FEATURED_CATALOG_SONGS,
} from '@365/core';
import { supabase, isSupabaseConfigured } from './supabase';
import { AppStorage } from './storage';

const fallbackSpotifyProvider = new SpotifyProvider({
  clientId: process.env.EXPO_PUBLIC_SPOTIFY_CLIENT_ID,
  enableFallback: true,
});

const CACHE_KEY_TODAY = '365_cache_today_song';
const CACHE_KEY_HISTORY = '365_cache_history_songs';

const INITIAL_DAILY_SONGS: DailySong[] = CURATED_DAILY_SONGS;

let inMemoryDailySongs = [...INITIAL_DAILY_SONGS];
let inMemorySubmissions: Submission[] = [];
let inMemoryReports: Report[] = [];
let cacheHydrated = false;
let proxyUnreachableUntil = 0;

async function saveLocalCache(key: string, data: any) {
  try {
    await AppStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore cache write errors
  }
}

function mapDailySongRow(data: any): DailySong {
  return {
    id: data.id,
    date: data.date,
    dayNumber: data.day_number,
    songId: data.song_id,
    song: data.song,
    submitterId: data.submitter_id || 'usr_community',
    submitterUsername: data.submitter_username || '365editorial',
    submitterDisplayName: data.submitter_display_name,
    publishedAt: data.published_at,
    status: data.status,
  };
}

function resolveSearchProxyBaseUrl(): string | null {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }

  // Only attempt localhost dev proxy in dev mode (release APKs block cleartext HTTP)
  if (typeof __DEV__ !== 'undefined' && !__DEV__) {
    return null;
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const hostname = window.location.hostname || 'localhost';
    return `http://${hostname}:3001`;
  }

  const hostUri = Constants.expoConfig?.hostUri;
  const hostIp = hostUri ? hostUri.split(':')[0] : null;
  const apiHost =
    hostIp && hostIp !== 'localhost' && hostIp !== '127.0.0.1'
      ? hostIp
      : Platform.OS === 'android'
      ? '10.0.2.2'
      : 'localhost';
  return `http://${apiHost}:3001`;
}

export const SongDataService = {
  /**
   * Hydrates in-memory daily songs and history from local persistent cache.
   */
  async hydrateFromCache(): Promise<{ today: DailySong; history: DailySong[] }> {
    if (!cacheHydrated) {
      cacheHydrated = true;
      try {
        const [cachedHistoryStr, cachedTodayStr] = await Promise.all([
          AppStorage.getItem(CACHE_KEY_HISTORY),
          AppStorage.getItem(CACHE_KEY_TODAY),
        ]);

        if (cachedHistoryStr) {
          const parsedHistory = JSON.parse(cachedHistoryStr);
          if (Array.isArray(parsedHistory) && parsedHistory.length > 0) {
            inMemoryDailySongs = parsedHistory;
          }
        }

        if (cachedTodayStr) {
          const parsedToday = JSON.parse(cachedTodayStr);
          if (parsedToday?.id) {
            const idx = inMemoryDailySongs.findIndex((s) => s.id === parsedToday.id);
            if (idx > 0) inMemoryDailySongs.splice(idx, 1);
            if (idx !== 0) inMemoryDailySongs.unshift(parsedToday);
            else inMemoryDailySongs[0] = parsedToday;
          }
        }
      } catch (e) {
        console.warn('[SongDataService] Cache hydrate warning:', e);
      }
    }

    return { today: inMemoryDailySongs[0], history: inMemoryDailySongs };
  },

  /**
   * Synchronously returns today's song for instant UI render.
   */
  getTodaySong(): DailySong {
    return inMemoryDailySongs[0];
  },

  /**
   * Fetches the latest live Today's Song from Supabase daily_songs table.
   */
  async fetchLiveTodaySong(): Promise<DailySong> {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase
          .from('daily_songs')
          .select('*')
          .eq('status', 'published')
          .order('date', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (data && !error) {
          const liveSong = mapDailySongRow(data);
          const existingIdx = inMemoryDailySongs.findIndex((s) => s.id === liveSong.id);
          if (existingIdx > 0) {
            inMemoryDailySongs.splice(existingIdx, 1);
          }
          if (inMemoryDailySongs.length === 0 || inMemoryDailySongs[0].id !== liveSong.id) {
            inMemoryDailySongs.unshift(liveSong);
          } else {
            inMemoryDailySongs[0] = liveSong;
          }
          saveLocalCache(CACHE_KEY_TODAY, liveSong);
          return liveSong;
        }
      } catch (e) {
        console.warn('[SongDataService] Failed to fetch live today song from Supabase:', e);
      }
    }
    return inMemoryDailySongs[0];
  },

  getHistory(): DailySong[] {
    return inMemoryDailySongs;
  },

  async fetchLiveHistory(): Promise<DailySong[]> {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase
          .from('daily_songs')
          .select('*')
          .eq('status', 'published')
          .order('date', { ascending: false })
          .limit(100);

        if (data && !error && data.length > 0) {
          const liveHistory: DailySong[] = data.map(mapDailySongRow);

          // If the live archive already has substantial history, use it cleanly without mixing stale seed dates.
          let result = [...liveHistory];
          if (result.length < 10) {
            for (const s of CURATED_DAILY_SONGS) {
              if (!result.some((m) => m.dayNumber === s.dayNumber || m.date === s.date)) {
                result.push(s);
              }
            }
          }
          result.sort((a, b) => b.dayNumber - a.dayNumber);

          inMemoryDailySongs = result;
          saveLocalCache(CACHE_KEY_HISTORY, result);
          return result;
        }
      } catch (e) {
        console.warn('[SongDataService] Failed to fetch live history from Supabase:', e);
      }
    }
    return inMemoryDailySongs;
  },

  getDaySong(dayNumber: number): DailySong | null {
    return inMemoryDailySongs.find((d) => d.dayNumber === dayNumber) ?? null;
  },

  getFeaturedCatalog(): Song[] {
    return FEATURED_CATALOG_SONGS;
  },

  /**
   * Search track catalog via admin server proxy (when reachable) with fast timeout,
   * falling back seamlessly to direct live open music catalog search.
   */
  async searchCatalog(query: string): Promise<Song[]> {
    const trimmed = query?.trim();
    if (!trimmed) return [];

    const baseUrl = resolveSearchProxyBaseUrl();
    if (baseUrl && Date.now() >= proxyUnreachableUntil) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      try {
        const searchUrl = `${baseUrl}/api/spotify/search?q=${encodeURIComponent(trimmed)}`;
        const res = await fetch(searchUrl, { signal: controller.signal });
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.tracks) && json.tracks.length > 0) {
            return json.tracks;
          }
        }
      } catch {
        // Avoid repeated 2.5s stalls when local proxy isn't running
        proxyUnreachableUntil = Date.now() + 60_000;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    return fallbackSpotifyProvider.searchTracks(trimmed);
  },

  getActiveSubmissions(): Submission[] {
    return inMemorySubmissions.filter((s) => s.status === 'queued');
  },

  async getUserSubmission(userId: string): Promise<Submission | null> {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase
          .from('submissions')
          .select('*')
          .eq('user_id', userId)
          .eq('status', 'queued')
          .maybeSingle();

        if (!error) {
          if (data) {
            return {
              id: data.id,
              songId: data.song_id,
              song: data.song,
              userId: data.user_id,
              submitterUsername: data.submitter_username,
              submitterDisplayName: data.submitter_display_name,
              submittedAt: data.submitted_at,
              status: data.status,
              note: data.note,
            };
          }
          return null;
        }
      } catch (e) {
        console.warn('[SongDataService] Error querying user submission:', e);
      }
    }
    return inMemorySubmissions.find((s) => s.userId === userId && s.status === 'queued') ?? null;
  },

  async submitSong(
    song: Song,
    user: UserProfile,
    note?: string
  ): Promise<{ success: boolean; error?: string; errorCode?: string; submission?: Submission }> {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase.rpc('submit_song', {
          p_song: song,
          p_note: note || null,
        });

        if (error) {
          return {
            success: false,
            error: error.message || 'Failed to submit song to 365 queue.',
          };
        }

        const submissionId = data?.submissionId || `sub_${Date.now()}`;
        const newSubmission: Submission = {
          id: submissionId,
          songId: song.id,
          song,
          userId: user.id,
          submitterUsername: user.username,
          submitterDisplayName: user.displayName,
          submittedAt: new Date().toISOString(),
          status: 'queued',
          note,
        };

        inMemorySubmissions.push(newSubmission);
        return { success: true, submission: newSubmission };
      } catch (e: any) {
        return { success: false, error: e?.message || 'Network error submitting song.' };
      }
    }

    const eligibility = validateSubmissionEligibility(
      user,
      song.id,
      inMemorySubmissions,
      inMemorySubmissions
    );

    if (!eligibility.canSubmit) {
      return { success: false, error: eligibility.message, errorCode: eligibility.errorCode };
    }

    const newSubmission: Submission = {
      id: `sub_${Date.now()}_${song.providerSongId}`,
      songId: song.id,
      song,
      userId: user.id,
      submitterUsername: user.username,
      submitterDisplayName: user.displayName,
      submittedAt: new Date().toISOString(),
      status: 'queued',
      note,
    };

    inMemorySubmissions.push(newSubmission);
    return { success: true, submission: newSubmission };
  },

  async reportContent(
    report: Omit<Report, 'id' | 'createdAt' | 'status'>
  ): Promise<{ success: boolean; reportId?: string; error?: string }> {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase.rpc('report_item', {
          p_target_type: report.targetType,
          p_target_id: report.targetId,
          p_reason: report.reason,
          p_notes: report.notes || null,
        });

        if (error) {
          return { success: false, error: error.message || 'Unable to submit report.' };
        }
        if (data?.success) {
          return { success: true, reportId: data.reportId };
        }
      } catch (e: any) {
        return { success: false, error: e?.message || 'Network error submitting report.' };
      }
    }

    const newReport: Report = {
      ...report,
      id: `rep_${Date.now()}`,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    inMemoryReports.push(newReport);
    return { success: true, reportId: newReport.id };
  },

  async getLikedSongIds(): Promise<string[]> {
    try {
      const stored = await AppStorage.getItem('365_liked_song_ids');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  },

  async isSongLiked(id: string): Promise<boolean> {
    const list = await this.getLikedSongIds();
    return list.includes(id);
  },

  async toggleLikeSong(dailyId: string): Promise<{ isLiked: boolean }> {
    let list = await this.getLikedSongIds();
    let isNowLiked = false;

    if (list.includes(dailyId)) {
      list = list.filter((item) => item !== dailyId);
      isNowLiked = false;
    } else {
      list.push(dailyId);
      isNowLiked = true;
    }

    try {
      await AppStorage.setItem('365_liked_song_ids', JSON.stringify(list));
    } catch (e) {
      console.warn('[SongDataService] Error saving liked song:', e);
    }

    return { isLiked: isNowLiked };
  },
};
