import { useCallback } from "react";
import { useStore } from "jotai";
import { authTokensAtom } from "../atoms/auth";
import {
  localLinksAtom,
  listLocalTracks,
  playlistLinkKey,
} from "../lib/localMusic";
import { nextMixedBatch } from "../lib/mixedPlaylist";
import {
  mixedPlaylistAtom,
  queueEpochAtom,
  shuffleAtom,
} from "../atoms/playback";
import { useToast } from "../contexts/ToastContext";
import { isTrackUnavailable } from "../lib/trackAvailability";
import {
  blockedMessage,
  contentBlockReason,
  isContentBlocked,
  readContentPrefs,
} from "../lib/contentFilter";
import { usePlaybackActions } from "./usePlaybackActions";
import type { PlayableSource } from "../lib/trackSources";
import type { Track } from "../types";

const START_BATCH = 50;
const MAX_PAGES = 200;

interface PlaySourceOptions {
  shuffle?: boolean;
  startAt?: Track;
}

// Module-level so a press on any screen supersedes a pending one elsewhere.
let latestRequest = 0;

export function usePlaySource() {
  const store = useStore();
  const { playFromSource, playAllFromSource, appendToQueue } =
    usePlaybackActions();
  const { showToast } = useToast();

  return useCallback(
    async (src: PlayableSource, opts: PlaySourceOptions = {}) => {
      const prefs = readContentPrefs(store);
      const startBlocked =
        opts.startAt && contentBlockReason(opts.startAt, prefs);
      if (startBlocked) {
        showToast(blockedMessage(startBlocked), "info");
        return false;
      }
      const request = ++latestRequest;
      const epochAtRequest = store.get(queueEpochAtom);
      const shuffleModeAtStart = store.get(shuffleAtom);
      const { meta } = src;

      const isPlayable = (t: Track) =>
        !isTrackUnavailable(t) && !isContentBlocked(t, prefs);

      const userId = store.get(authTokensAtom)?.user_id;
      const linkIds =
        meta.type === "playlist" && userId
          ? store.get(localLinksAtom)[playlistLinkKey(userId, meta.id)]
          : undefined;
      if (linkIds?.length) {
        const current = () =>
          request === latestRequest &&
          store.get(queueEpochAtom) === epochAtRequest;
        try {
          const library = await listLocalTracks();
          const byId = new Map(library.map((track) => [track.id, track]));
          const local = linkIds
            .map((id) => byId.get(id))
            .filter((t): t is Track => !!t && isPlayable(t));
          if (!current()) return false;
          const loaded = src.loaded.map((t, index) => ({
            ...t,
            _playlistOrder: index,
          }));
          const startIndex = opts.startAt
            ? loaded.findIndex((t) => t.id === opts.startAt!.id)
            : -1;
          const remote =
            startIndex < 0
              ? loaded
              : [
                  ...loaded.slice(startIndex + 1),
                  ...(src.hasMore && !shuffleModeAtStart
                    ? []
                    : loaded.slice(0, startIndex)),
                ];
          const batch = await nextMixedBatch(
            {
              playlistId: String(meta.id),
              offset: src.nextOffset ?? src.loaded.length,
              hasMore: !!src.fetchPage && (src.hasMore ?? true),
              total: src.total,
              order: src.order,
              direction: src.direction,
              shuffle: !!opts.shuffle || shuffleModeAtStart,
              remote,
              local: local.map((t, i) => ({
                ...t,
                _playlistOrder: Number.MAX_SAFE_INTEGER - local.length + i,
              })),
            },
            prefs,
            Math.random,
            current,
          );
          if (!current()) return false;
          const items = opts.startAt
            ? [opts.startAt, ...batch.tracks]
            : batch.tracks;
          const started = await playAllFromSource(items, {
            prepared: true,
            source: { ...meta, allTracks: items },
          });
          if (started && store.get(queueEpochAtom) === epochAtRequest + 1)
            store.set(mixedPlaylistAtom, batch.next);
          return started;
        } catch (error) {
          if (current()) showToast("Couldn't load the mixed playlist", "error");
          console.error("Mixed playlist load failed:", error);
          return false;
        }
      }

      const seen = new Set<number>();
      const tracks: Track[] = [];
      let playableCount = 0;
      const take = (items: Track[]) => {
        const fresh: Track[] = [];
        let newIds = 0;
        for (const t of items) {
          if (src.dedupe) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            newIds++;
          }
          if (src.include && !src.include(t)) continue;
          fresh.push(t);
          if (isPlayable(t)) playableCount++;
        }
        tracks.push(...fresh);
        return { fresh, newIds };
      };
      take(src.loaded);

      let offset = src.nextOffset ?? src.loaded.length;
      let hasMore = !!src.fetchPage && (src.hasMore ?? true);
      let pages = 0;
      const fetchNext = async () => {
        const page = await src.fetchPage!(offset);
        pages++;
        offset += page.items.length;
        const { fresh, newIds } = take(page.items);
        hasMore =
          page.hasMore &&
          page.items.length > 0 &&
          pages < MAX_PAGES &&
          (!src.dedupe || newIds > 0);
        return fresh;
      };

      const startAt = opts.startAt;
      const startNow = !!startAt && tracks.some((t) => t.id === startAt.id);
      let failed = false;
      try {
        while (!startNow && hasMore && playableCount < START_BATCH) {
          await fetchNext();
          if (
            request !== latestRequest ||
            store.get(queueEpochAtom) !== epochAtRequest
          ) {
            return false;
          }
        }
      } catch (err) {
        console.error(`Failed to load ${meta.type} tracks:`, err);
        hasMore = false;
        failed = true;
      }

      if (
        request !== latestRequest ||
        store.get(queueEpochAtom) !== epochAtRequest
      ) {
        return false;
      }
      if (tracks.length === 0) {
        if (failed) showToast("Couldn't load tracks", "error");
        return false;
      }

      const source = { ...meta, allTracks: tracks };
      let started = true;
      try {
        if (startAt) {
          const idx = tracks.findIndex((t) => t.id === startAt.id);
          // More pages are coming: don't wrap to the tracks before the click.
          const noWrap = hasMore && idx > 0 && !store.get(shuffleAtom);
          await playFromSource(startAt, noWrap ? tracks.slice(idx) : tracks, {
            source,
            albumMode: src.albumMode,
          });
        } else {
          started = await playAllFromSource(tracks, {
            source,
            albumMode: src.albumMode,
            shuffle: opts.shuffle,
          });
        }
      } catch (err) {
        console.error(`Failed to play ${meta.type}:`, err);
        return false;
      }
      if (!started) {
        const reason = tracks
          .map((t) => contentBlockReason(t, prefs))
          .find((r) => r !== null);
        showToast(
          reason ? blockedMessage(reason) : "No playable tracks",
          "info",
        );
        return false;
      }

      // playFromSource / playAllFromSource replace the queue exactly once.
      const ourEpoch = epochAtRequest + 1;
      const stillOurs = () => store.get(queueEpochAtom) === ourEpoch;
      const shuffleAppend = !!opts.shuffle && !shuffleModeAtStart;

      if (hasMore) {
        void (async () => {
          try {
            while (hasMore && stillOurs()) {
              const fresh = await fetchNext();
              if (!stillOurs()) return;
              const playable = fresh.filter((t) => !isTrackUnavailable(t));
              if (playable.length > 0) {
                appendToQueue(playable, {
                  shuffle: shuffleAppend,
                  source: { type: meta.type, id: meta.id },
                });
              }
            }
          } catch (err) {
            console.error(`Failed to load remaining ${meta.type} tracks:`, err);
          }
        })();
      }
      return true;
    },
    [store, playFromSource, playAllFromSource, appendToQueue, showToast],
  );
}
