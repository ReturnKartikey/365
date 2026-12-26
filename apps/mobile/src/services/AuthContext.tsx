import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { UserProfile } from '@365/core';
import { supabase, isSupabaseConfigured } from './supabase';
import { AppStorage } from './storage';
import { Platform } from 'react-native';
import * as Linking from 'expo-linking';
import queryString from 'query-string';
import { NotificationService } from './NotificationService';

interface AuthContextType {
  user: UserProfile | null;
  isLoading: boolean;
  signInWithGoogle: () => Promise<UserProfile>;
  signInWithVerifiedEmail: (email: string) => Promise<UserProfile>;
  signInAsGuest: () => Promise<UserProfile>;
  signOut: () => Promise<void>;
  updateNotificationPrefs: (prefs: Partial<UserProfile['notificationPrefs']>) => Promise<void>;
}

const STORAGE_KEY = '365_user_session';

const GUEST_ADJECTIVES = [
  'cosmic', 'vinyl', 'echo', 'analog', 'sonic', 'velvet', 'groove',
  'ambient', 'midnight', 'retro', 'indigo', 'neon', 'mellow',
  'harmonic', 'astral', 'golden', 'stellar', 'lunar', 'vintage',
  'drift', 'mystic', 'solitary', 'silent', 'reverie',
];

const GUEST_NOUNS = [
  'wanderer', 'listener', 'seeker', 'scout', 'curator', 'voyager',
  'drifter', 'tuner', 'nomad', 'spirit', 'cadence', 'audiophile',
  'groover', 'strummer', 'selector', 'chaser', 'weaver',
];

export function generateRandomGuestIdentity(): { username: string; displayName: string } {
  const adj = GUEST_ADJECTIVES[Math.floor(Math.random() * GUEST_ADJECTIVES.length)];
  const noun = GUEST_NOUNS[Math.floor(Math.random() * GUEST_NOUNS.length)];
  const num = Math.floor(100 + Math.random() * 900);

  const username = `${adj}_${noun}_${num}`;
  const displayName = `${adj.charAt(0).toUpperCase() + adj.slice(1)} ${noun.charAt(0).toUpperCase() + noun.slice(1)}`;

  return { username, displayName };
}

export function formatEmailToUsernameAndDisplayName(email: string): { username: string; displayName: string } {
  const local = (email.split('@')[0] || 'listener').trim().toLowerCase();

  let nameWithoutTrailingNumbers = local.replace(/\d+$/, '');
  if (!nameWithoutTrailingNumbers || nameWithoutTrailingNumbers.length < 2) {
    nameWithoutTrailingNumbers = local;
  }

  let username = nameWithoutTrailingNumbers.replace(/[^a-z0-9_]/g, '');
  if (!username || username.length < 2) {
    username = local.replace(/[^a-z0-9_]/g, '') || `user_${Math.floor(1000 + Math.random() * 9000)}`;
  }

  const nameParts = (nameWithoutTrailingNumbers || local)
    .replace(/[._\-+]/g, ' ')
    .trim()
    .split(/\s+/);

  let displayName = nameParts
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');

  if (!displayName) {
    displayName = username.charAt(0).toUpperCase() + username.slice(1);
  }

  return { username, displayName };
}

const AuthContext = createContext<AuthContextType | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const processedAuthCodesRef = useRef<Set<string>>(new Set());

  const fetchSupabaseProfile = useCallback(async (authUserId: string): Promise<UserProfile | null> => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', authUserId)
        .maybeSingle();

      if (data && !error) {
        return {
          id: data.id,
          authProvider: data.is_guest ? 'guest' : 'google',
          displayName: data.display_name,
          username: data.username,
          avatar: data.avatar_url,
          isGuest: data.is_guest,
          isBanned: data.is_banned,
          notificationPrefs: {
            dailyRelease:
              data.notification_prefs?.dailyRelease ??
              data.notification_prefs?.daily_release ??
              true,
            songSelected:
              data.notification_prefs?.songSelected ??
              data.notification_prefs?.song_selected ??
              true,
          },
          fcmTokens: data.push_tokens || [],
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
    } catch (e) {
      console.warn('[AuthContext] Failed to fetch profile from Supabase:', e);
    }
    return null;
  }, []);

  const saveUser = useCallback(async (newUser: UserProfile | null) => {
    setUser(newUser);
    try {
      if (newUser) {
        await AppStorage.setItem(STORAGE_KEY, JSON.stringify(newUser));
        NotificationService.registerForPushNotifications(newUser.id).catch((err) =>
          console.warn('[AuthContext] Push token registration warning:', err)
        );
      } else {
        await AppStorage.removeItem(STORAGE_KEY);
      }
    } catch (e) {
      console.warn('Failed to save user session:', e);
    }
  }, []);

  useEffect(() => {
    const loadSession = async () => {
      try {
        const stored = await AppStorage.getItem(STORAGE_KEY);
        if (stored) {
          setUser(JSON.parse(stored));
        }

        if (isSupabaseConfigured) {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.user) {
            const profile = await fetchSupabaseProfile(session.user.id);
            if (profile) {
              await saveUser(profile);
            }
          }
        }
      } catch (e) {
        console.warn('Failed to restore user session:', e);
      } finally {
        setIsLoading(false);
      }
    };

    loadSession();

    // Deep link listener for native OAuth redirects.
    // On web, /auth-callback handles token & PKCE exchange to prevent duplicate exchange races.
    const handleDeepLink = async (event: { url: string }) => {
      try {
        if (
          Platform.OS === 'web' &&
          typeof window !== 'undefined' &&
          window.location.pathname.includes('auth-callback')
        ) {
          return;
        }

        const url = event.url;
        if (!url || (!url.includes('access_token') && !url.includes('code='))) return;

        const hash = url.split('#')[1] || '';
        const hashParams = queryString.parse(hash);
        const parsedUrl = queryString.parseUrl(url);
        const code = parsedUrl.query.code as string | undefined;

        if (hashParams.access_token && hashParams.refresh_token) {
          const { data: sessionData } = await supabase.auth.setSession({
            access_token: hashParams.access_token as string,
            refresh_token: hashParams.refresh_token as string,
          });
          if (sessionData?.user) {
            const profile = await fetchSupabaseProfile(sessionData.user.id);
            if (profile) await saveUser(profile);
          }
        } else if (code && !processedAuthCodesRef.current.has(code)) {
          processedAuthCodesRef.current.add(code);
          const { data: sessionData } = await supabase.auth.exchangeCodeForSession(code);
          if (sessionData?.user) {
            const profile = await fetchSupabaseProfile(sessionData.user.id);
            if (profile) await saveUser(profile);
          }
        }
      } catch (err) {
        console.warn('[AuthContext] Deep link auth handle error:', err);
      }
    };

    const linkSub = Linking.addEventListener('url', handleDeepLink);
    Linking.getInitialURL().then((url) => {
      if (url) handleDeepLink({ url });
    });

    if (isSupabaseConfigured) {
      const { data: authListener } = supabase.auth.onAuthStateChange(async (event: any, session: any) => {
        if (session?.user) {
          const profile = await fetchSupabaseProfile(session.user.id);
          if (profile) {
            await saveUser(profile);
          }
        } else if (event === 'SIGNED_OUT') {
          await saveUser(null);
        }
      });

      return () => {
        linkSub.remove();
        authListener?.subscription.unsubscribe();
      };
    }

    return () => {
      linkSub.remove();
    };
  }, [fetchSupabaseProfile, saveUser]);

  const signInWithGoogle = useCallback(async (): Promise<UserProfile> => {
    if (isSupabaseConfigured) {
      if (Platform.OS === 'web') {
        const redirectUrl = typeof window !== 'undefined'
          ? `${window.location.origin}/auth-callback`
          : undefined;

        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: redirectUrl,
          },
        });
        if (error) throw error;
        return new Promise(() => {});
      } else {
        const redirectUrl = Linking.createURL('auth-callback');
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: redirectUrl,
            skipBrowserRedirect: true,
          },
        });

        if (error) {
          console.warn('[AuthContext] Supabase OAuth initiation error:', error);
          throw error;
        }

        if (data?.url) {
          await Linking.openURL(data.url);
          return new Promise(() => {});
        }
      }
    }

    // Offline Fallback User (only reached when Supabase is not configured)
    const googleUser: UserProfile = {
      id: user?.id && !user.isGuest ? user.id : `usr_g_${Date.now()}`,
      authProvider: 'google',
      displayName: 'Alex Rivers',
      username: 'alexrivers',
      avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=200&q=80',
      isGuest: false,
      isBanned: false,
      notificationPrefs: {
        dailyRelease: true,
        songSelected: true,
      },
      fcmTokens: [],
      createdAt: user?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await saveUser(googleUser);
    return googleUser;
  }, [saveUser, user]);

  const signInWithVerifiedEmail = useCallback(async (email: string): Promise<UserProfile> => {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase is not configured. Continue as Guest for offline preview.');
    }

    const cleanEmail = email.trim().toLowerCase();
    const { username: cleanUsername, displayName: cleanDisplayName } =
      formatEmailToUsernameAndDisplayName(cleanEmail);

    const devPassword = `365Auth!${cleanUsername}`;

    // 1. Standard client login
    let authUser: any = null;
    let { data: sessionData, error: sessionErr } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password: devPassword,
    });
    if (sessionData?.user && sessionData?.session) {
      authUser = sessionData.user;
    }

    let finalErrorMessage: string | null = sessionErr?.message ?? null;

    // 2. If user doesn't exist yet, sign up via standard client signUp
    if (sessionErr) {
      const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
        email: cleanEmail,
        password: devPassword,
        options: {
          data: {
            display_name: cleanDisplayName,
            username: cleanUsername,
          },
        },
      });

      if (signUpErr) {
        console.error('[AuthContext] signUp error:', signUpErr);
        throw new Error(`Sign in failed: ${sessionErr.message}`);
      }

      if (!signUpData?.session) {
        throw new Error(
          'Account created — please verify your email before signing in, or use Browser Google Sign-In.'
        );
      }

      authUser = signUpData.user;
      finalErrorMessage = null;
    }

    if (finalErrorMessage || !authUser) {
      console.error('[AuthContext] signInWithPassword error:', finalErrorMessage);
      throw new Error(
        `Sign in failed: ${finalErrorMessage || 'Could not establish user session with Supabase.'}`
      );
    }

    const userId = authUser.id;
    let profile = await fetchSupabaseProfile(userId);
    if (!profile) {
      profile = {
        id: userId,
        authProvider: 'google',
        displayName: cleanDisplayName,
        username: cleanUsername,
        avatar:
          authUser.user_metadata?.avatar_url ||
          authUser.user_metadata?.picture ||
          undefined,
        isGuest: false,
        isBanned: false,
        notificationPrefs: { dailyRelease: true, songSelected: true },
        fcmTokens: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    await saveUser(profile);
    return profile;
  }, [fetchSupabaseProfile, saveUser]);

  const signInAsGuest = useCallback(async (): Promise<UserProfile> => {
    const { username: guestUsername, displayName: guestDisplayName } = generateRandomGuestIdentity();

    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (data?.user && !error) {
          // Only update profile display fields — never mutate protected role columns (is_guest)
          await supabase
            .from('users')
            .update({
              username: guestUsername,
              display_name: guestDisplayName,
            })
            .eq('id', data.user.id);

          const profile = await fetchSupabaseProfile(data.user.id);
          if (profile) {
            await saveUser(profile);
            return profile;
          }
        }
      } catch (e) {
        console.warn('[AuthContext] Supabase anonymous sign in error:', e);
      }
    }

    const guestUser: UserProfile = {
      id: `usr_guest_${Date.now()}`,
      authProvider: 'guest',
      displayName: guestDisplayName,
      username: guestUsername,
      isGuest: true,
      isBanned: false,
      notificationPrefs: {
        dailyRelease: false,
        songSelected: false,
      },
      fcmTokens: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await saveUser(guestUser);
    return guestUser;
  }, [fetchSupabaseProfile, saveUser]);

  const signOut = useCallback(async (): Promise<void> => {
    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut();
      } catch (e) {
        console.warn('Supabase sign out error:', e);
      }
    }
    await saveUser(null);
  }, [saveUser]);

  const updateNotificationPrefs = useCallback(async (prefs: Partial<UserProfile['notificationPrefs']>) => {
    if (!user) return;
    const updated: UserProfile = {
      ...user,
      notificationPrefs: {
        ...user.notificationPrefs,
        ...prefs,
      },
      updatedAt: new Date().toISOString(),
    };
    await saveUser(updated);

    if (isSupabaseConfigured && !user.isGuest) {
      try {
        const { error } = await supabase
          .from('users')
          .update({
            notification_prefs: updated.notificationPrefs,
            updated_at: updated.updatedAt,
          })
          .eq('id', user.id);
        if (error) {
          console.warn('Failed to sync notification prefs to Supabase:', error.message);
        }
      } catch (e) {
        console.warn('Failed to sync notification prefs to Supabase:', e);
      }
    }
  }, [saveUser, user]);

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      isLoading,
      signInWithGoogle,
      signInWithVerifiedEmail,
      signInAsGuest,
      signOut,
      updateNotificationPrefs,
    }),
    [user, isLoading, signInWithGoogle, signInWithVerifiedEmail, signInAsGuest, signOut, updateNotificationPrefs]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
