import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  Image,
  TouchableOpacity,
  Modal,
  Linking,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ExternalLink, X, Play, Pause } from 'lucide-react-native';
import { useTheme } from '../../src/theme/ThemeContext';
import { SongDataService } from '../../src/services/SongDataService';
import { GlobalAudioService } from '../../src/services/AudioService';
import { M3Button } from '../../src/components/M3Button';
import { HookPlayButton } from '../../src/components/HookPlayButton';
import type { DailySong } from '@365/core';

export default function HistoryScreen() {
  const { colors, typography, shapes } = useTheme();
  const [historyItems, setHistoryItems] = useState<DailySong[]>(SongDataService.getHistory());
  const [activeDetailSong, setActiveDetailSong] = useState<DailySong | null>(null);
  const [playingSongId, setPlayingSongId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    SongDataService.hydrateFromCache().then(({ history }) => {
      if (active && history?.length) setHistoryItems(history);
      SongDataService.fetchLiveHistory().then((items) => {
        if (active && items && items.length > 0) {
          setHistoryItems(items);
        }
      });
    });

    return () => {
      active = false;
      GlobalAudioService.stop().catch(() => {});
    };
  }, []);

  const handleListen = async (song: DailySong) => {
    const url =
      song.song.externalUrls.spotify ||
      song.song.externalUrls.web ||
      `https://open.spotify.com/track/${song.song.providerSongId}`;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(url, '_blank');
      return;
    }

    try {
      const canOpen = await Linking.canOpenURL(url);
      if (canOpen) {
        await Linking.openURL(url);
      } else {
        await Linking.openURL(`https://open.spotify.com/search/${encodeURIComponent(song.song.title)}`);
      }
    } catch {
      Linking.openURL(`https://open.spotify.com/search/${encodeURIComponent(song.song.title)}`);
    }
  };

  const handleQuickPlay = async (song: DailySong, e: any) => {
    e?.stopPropagation?.();
    if (playingSongId === song.id) {
      await GlobalAudioService.pause();
      setPlayingSongId(null);
      return;
    }

    const previewUrl = song.song.metadata?.previewUrl;
    if (!previewUrl) return;

    const ok = await GlobalAudioService.playPreview(previewUrl, (status) => {
      if (status.didJustFinish) {
        setPlayingSongId(null);
      }
    });
    if (ok) {
      setPlayingSongId(song.id);
    }
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.background }]} edges={['top', 'left', 'right']}>
      <View style={styles.container}>
        {/* Archive Masthead */}
        <View style={styles.header}>
          <Text
            style={[
              styles.screenTitle,
              {
                color: colors.onBackground,
                fontFamily: typography.headlineMedium.fontFamilySerif,
              },
            ]}
          >
            History
          </Text>
        </View>

        {/* List of Days */}
        <FlatList
          data={historyItems}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => {
            const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const parts = (item.date || '').split('-');
            const formattedDate = parts.length === 3 
              ? `${shortMonths[parseInt(parts[1], 10) - 1]} ${parseInt(parts[2], 10)}` 
              : item.date;

            return (
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => setActiveDetailSong(item)}
                style={[
                  styles.historyCard,
                  {
                    backgroundColor: colors.surfaceContainerLow,
                    borderRadius: shapes.large,
                  },
                ]}
              >
                <Image
                  source={{ uri: item.song.artworkUrl }}
                  style={[styles.artThumb, { borderRadius: shapes.medium }]}
                />

                <View style={styles.cardInfo}>
                  <View style={styles.dayBadgeRow}>
                    <Text
                      style={[
                        styles.dateBadge,
                        {
                          color: colors.primary,
                          fontFamily: typography.labelMedium.fontFamilySans,
                          fontWeight: '600',
                          letterSpacing: 0.3,
                        },
                      ]}
                    >
                      Day {item.dayNumber} • {formattedDate}
                    </Text>
                  </View>

                  <Text
                    style={[
                      styles.songTitle,
                      {
                        color: colors.onSurface,
                        fontFamily: typography.titleMedium.fontFamilySans,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {item.song.title}
                  </Text>
                  <Text
                    style={[
                      styles.songArtist,
                      {
                        color: colors.onSurfaceVariant,
                        fontFamily: typography.bodyMedium.fontFamilySans,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {item.song.artist}
                  </Text>
                </View>

                {/* Quick Inline Audio Play Button */}
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={(e) => handleQuickPlay(item, e)}
                  style={[
                    styles.quickPlayBtn,
                    {
                      backgroundColor:
                        playingSongId === item.id ? colors.primary : colors.surfaceContainerHighest,
                    },
                  ]}
                >
                  {playingSongId === item.id ? (
                    <Pause size={16} color={colors.onPrimary} fill={colors.onPrimary} />
                  ) : (
                    <Play
                      size={16}
                      color={colors.onSurface}
                      fill={colors.onSurface}
                      style={{ marginLeft: 2 }}
                    />
                  )}
                </TouchableOpacity>
              </TouchableOpacity>
            );
          }}
        />
      </View>

      {/* Song Detail Bottom Sheet Modal */}
      <Modal
        visible={activeDetailSong !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setActiveDetailSong(null)}
      >
        <View style={styles.sheetOverlay}>
          {/* Tapping outside the card closes it */}
          <TouchableOpacity
            style={StyleSheet.absoluteFillObject}
            activeOpacity={1}
            onPress={() => setActiveDetailSong(null)}
          />

          <View
            style={[
              styles.sheetContent,
              {
                backgroundColor: colors.surfaceContainerHigh,
                borderTopLeftRadius: shapes.extraLarge,
                borderTopRightRadius: shapes.extraLarge,
              },
            ]}
          >
            <View style={styles.sheetHeader}>
              <View style={[styles.dragHandle, { backgroundColor: colors.outlineVariant }]} />
              <TouchableOpacity
                onPress={() => setActiveDetailSong(null)}
                style={styles.closeSheetBtn}
              >
                <X size={20} color={colors.onSurfaceVariant} />
              </TouchableOpacity>
            </View>

            {activeDetailSong && (
              <View style={styles.sheetBody}>
                <Image
                  source={{ uri: activeDetailSong.song.artworkUrl }}
                  style={[styles.sheetArtwork, { borderRadius: shapes.large }]}
                />

                <Text
                  style={[
                    styles.sheetDayTitle,
                    {
                      color: colors.primary,
                      fontFamily: typography.headlineSmall.fontFamilySerif,
                    },
                  ]}
                >
                  {(() => {
                    const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const parts = (activeDetailSong.date || '').split('-');
                    return parts.length === 3 ? `${shortMonths[parseInt(parts[1], 10) - 1]} ${parseInt(parts[2], 10)}` : activeDetailSong.date;
                  })()}
                </Text>

                <Text
                  style={[
                    styles.sheetSongTitle,
                    {
                      color: colors.onSurface,
                      fontFamily: typography.headlineSmall.fontFamilySerif,
                    },
                  ]}
                  numberOfLines={2}
                >
                  {activeDetailSong.song.title}
                </Text>

                <Text
                  style={[
                    styles.sheetSongArtist,
                    {
                      color: colors.onSurfaceVariant,
                      fontFamily: typography.titleMedium.fontFamilySans,
                    },
                  ]}
                >
                  {activeDetailSong.song.artist}
                </Text>

                <Text
                  style={[
                    styles.sheetAttribution,
                    {
                      color: colors.onSurfaceVariant,
                      fontFamily: typography.bodySmall.fontFamilySans,
                    },
                  ]}
                >
                  Submitted by @{activeDetailSong.submitterUsername}
                </Text>

                <View style={{ marginTop: 22, width: '100%', gap: 12 }}>
                  <HookPlayButton
                    song={activeDetailSong.song}
                    durationSeconds={15}
                    style={{ width: '100%' }}
                  />

                  <M3Button
                    label="Listen on Spotify"
                    onPress={() => handleListen(activeDetailSong)}
                    icon={<ExternalLink size={20} color={colors.onPrimary} />}
                    size="large"
                    style={{ width: '100%' }}
                  />
                </View>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  container: {
    flex: 1,
    paddingHorizontal: 24,
  },
  header: {
    paddingTop: 16,
    paddingBottom: 12,
    minHeight: 58,
    justifyContent: 'center',
  },
  screenTitle: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.3,
  },
  listContent: {
    paddingBottom: 32,
    gap: 12,
  },
  historyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
  },
  artThumb: {
    width: 60,
    height: 60,
  },
  cardInfo: {
    flex: 1,
    marginLeft: 14,
  },
  dayBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  dayBadge: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  dateBadge: {
    fontSize: 12,
  },
  songTitle: {
    fontSize: 16,
  },
  songArtist: {
    fontSize: 13,
    marginTop: 2,
  },
  quickPlayBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 4,
    marginLeft: 8,
  },
  sheetOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  sheetContent: {
    paddingHorizontal: 28,
    paddingBottom: 40,
    paddingTop: 12,
    alignItems: 'center',
  },
  sheetHeader: {
    width: '100%',
    alignItems: 'center',
    position: 'relative',
    height: 28,
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: 4,
  },
  closeSheetBtn: {
    position: 'absolute',
    right: 0,
    top: 0,
    padding: 4,
  },
  sheetBody: {
    alignItems: 'center',
    width: '100%',
    marginTop: 12,
  },
  sheetArtwork: {
    width: 180,
    height: 180,
    marginBottom: 16,
  },
  sheetDayTitle: {
    fontSize: 20,
    marginBottom: 4,
  },
  sheetSongTitle: {
    fontSize: 22,
    textAlign: 'center',
    marginBottom: 4,
  },
  sheetSongArtist: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 8,
  },
  sheetAttribution: {
    fontSize: 13,
  },
});
