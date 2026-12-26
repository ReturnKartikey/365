import { Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { supabase, isSupabaseConfigured } from './supabase';
import { AppStorage } from './storage';

const EXPO_PUSH_TOKEN_REGEX = /^Expo(nent)?PushToken\[.+\]$/;

// Safe selective loaders from expo-notifications (avoiding ExpoPushTokenManager in Expo Go)
let scheduleNotificationAsync: any = null;
let setNotificationChannelAsync: any = null;
let setNotificationHandler: any = null;
let requestPermissionsAsync: any = null;
let getPermissionsAsync: any = null;

if (Platform.OS !== 'web') {
  try {
    scheduleNotificationAsync = require('expo-notifications/build/scheduleNotificationAsync').default;
  } catch (e) {
    console.warn('[NotificationService] scheduleNotificationAsync not available:', e);
  }

  try {
    setNotificationChannelAsync = require('expo-notifications/build/setNotificationChannelAsync').default;
  } catch (e) {
    console.warn('[NotificationService] setNotificationChannelAsync not available:', e);
  }

  try {
    const handler = require('expo-notifications/build/NotificationsHandler');
    setNotificationHandler = handler.setNotificationHandler;
  } catch (e) {
    console.warn('[NotificationService] NotificationsHandler not available:', e);
  }

  try {
    const perms = require('expo-notifications/build/NotificationPermissions');
    requestPermissionsAsync = perms.requestPermissionsAsync;
    getPermissionsAsync = perms.getPermissionsAsync;
  } catch (e) {
    console.warn('[NotificationService] NotificationPermissions not available:', e);
  }
}

if (setNotificationHandler) {
  try {
    setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
      }),
    });
  } catch (err) {
    console.warn('[NotificationService] setNotificationHandler error:', err);
  }
}

const PUSH_TOKEN_STORAGE_KEY = '365_device_push_token';

export interface InAppNotificationEvent {
  id: string;
  type: 'daily_release' | 'song_selected';
  title: string;
  subtitle?: string;
  body: string;
  dayNumber?: number;
  songTitle?: string;
  artist?: string;
  artworkUrl?: string;
  songId?: string;
}

type InAppListener = (event: InAppNotificationEvent) => void;
const inAppListeners = new Set<InAppListener>();

function isValidRemoteExpoToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    EXPO_PUSH_TOKEN_REGEX.test(token) &&
    !token.startsWith('ExponentPushToken[expo_')
  );
}

export const NotificationService = {
  subscribeInApp(listener: InAppListener): () => void {
    inAppListeners.add(listener);
    return () => inAppListeners.delete(listener);
  },

  emitInApp(event: InAppNotificationEvent): void {
    inAppListeners.forEach((fn) => {
      try {
        fn(event);
      } catch (err) {
        console.warn('[NotificationService] In-app listener error:', err);
      }
    });
  },

  async initialize(): Promise<void> {
    if (requestPermissionsAsync) {
      try {
        const existing = (await getPermissionsAsync?.()) || { status: 'undetermined' };
        if (existing.status !== 'granted') {
          const res = await requestPermissionsAsync();
          console.info('[NotificationService] Native notification permission status:', res.status);
        }
      } catch (permErr) {
        console.warn('[NotificationService] Permission request warning:', permErr);
      }
    }

    if (Platform.OS === 'android' && setNotificationChannelAsync) {
      try {
        await setNotificationChannelAsync('daily-release', {
          name: 'Daily Song Release',
          description: 'Community daily song drop at 7:00 PM IST',
          importance: 5,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#E09F3E',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
        });

        await setNotificationChannelAsync('song-selected', {
          name: 'Song Selected Alert',
          description: 'Alert when your submitted track is chosen as the daily 365',
          importance: 5,
          vibrationPattern: [0, 200, 100, 200],
          lightColor: '#E09F3E',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
        });
      } catch (err) {
        console.warn('[NotificationService] Error initializing Android channels:', err);
      }
    }
  },

  /**
   * Requests notification permission and obtains a real Expo Push Token on physical standalone builds.
   * Synthetic/placeholder identifiers are never uploaded to Supabase push_tokens.
   */
  async registerForPushNotifications(userId?: string): Promise<string | null> {
    try {
      if (Platform.OS === 'web') return null;

      if (requestPermissionsAsync) {
        try {
          const existing = (await getPermissionsAsync?.()) || { status: 'undetermined' };
          if (existing.status !== 'granted') {
            const res = await requestPermissionsAsync();
            if (res?.status !== 'granted') return null;
          }
        } catch {}
      }

      const isExpoGo =
        Constants.appOwnership === 'expo' ||
        Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

      if (isExpoGo) {
        return null;
      }

      try {
        const Notifications = require('expo-notifications');
        const projectId = Constants.expoConfig?.extra?.eas?.projectId;
        const pushTokenData = await Notifications.getExpoPushTokenAsync(
          projectId ? { projectId } : undefined
        );
        const token = pushTokenData?.data;
        if (isValidRemoteExpoToken(token)) {
          await AppStorage.setItem(PUSH_TOKEN_STORAGE_KEY, token);
          if (userId && isSupabaseConfigured) {
            await this.syncPushTokenToSupabase(userId, token);
          }
          return token;
        }
      } catch (realTokenErr) {
        console.info('[NotificationService] Real Expo push token unavailable:', realTokenErr);
      }

      return null;
    } catch (error) {
      console.warn('[NotificationService] registerForPushNotifications error:', error);
      return null;
    }
  },

  async syncPushTokenToSupabase(userId: string, token: string): Promise<void> {
    if (!isSupabaseConfigured || !userId || !isValidRemoteExpoToken(token)) return;

    try {
      const { data: userRecord, error: fetchErr } = await supabase
        .from('users')
        .select('push_tokens')
        .eq('id', userId)
        .maybeSingle();

      if (fetchErr) {
        console.warn('[NotificationService] Error querying user push tokens:', fetchErr);
        return;
      }

      const existingTokens: string[] = Array.isArray(userRecord?.push_tokens)
        ? userRecord.push_tokens.filter(isValidRemoteExpoToken)
        : [];
      if (!existingTokens.includes(token)) {
        const updatedTokens = [...existingTokens, token];
        const { error: updateErr } = await supabase
          .from('users')
          .update({
            push_tokens: updatedTokens,
            updated_at: new Date().toISOString(),
          })
          .eq('id', userId);

        if (updateErr) {
          console.warn('[NotificationService] Failed to update push tokens in Supabase:', updateErr);
        }
      }
    } catch (e) {
      console.warn('[NotificationService] syncPushTokenToSupabase exception:', e);
    }
  },

  /**
   * Triggers an immediate local notification (native notification shade + in-app banner on web/foreground).
   */
  async triggerTestNotification(
    type: 'daily_release' | 'song_selected',
    options?: {
      dayNumber?: number;
      songTitle?: string;
      artist?: string;
      artworkUrl?: string;
    }
  ): Promise<void> {
    const dayNumber = options?.dayNumber;
    const songTitle = options?.songTitle || 'Today’s Track';
    const artist = options?.artist || '365 Community';

    const title =
      type === 'daily_release'
        ? `🎧 Today's 365 is here${dayNumber ? `. Day ${dayNumber} has arrived.` : '.'}`
        : `🎉 Your song was chosen as today's 365!`;

    const body =
      type === 'daily_release'
        ? `${songTitle} — ${artist}`
        : `"${songTitle}" by ${artist} is now playing for the entire 365 community.`;

    const channelId = type === 'daily_release' ? 'daily-release' : 'song-selected';

    // Always emit in-app heads-up banner so testing works cleanly on web & foregrounded devices
    this.emitInApp({
      id: `test_${Date.now()}`,
      type,
      title,
      subtitle: type === 'daily_release' ? '7:00 PM IST • Today' : 'Community Selection',
      body,
      dayNumber,
      songTitle,
      artist,
      artworkUrl: options?.artworkUrl,
    });

    if (scheduleNotificationAsync) {
      try {
        await scheduleNotificationAsync({
          content: {
            title,
            body,
            data: { type, dayNumber, songTitle, artist },
            sound: 'default',
            channelId,
            color: '#E09F3E',
            badge: 1,
          },
          trigger: null,
        });
      } catch (e) {
        console.warn('[NotificationService] Error scheduling native notification:', e);
      }
    }
  },
};
