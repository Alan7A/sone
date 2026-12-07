import { getPlaylistTracksPage } from "../api/tidal";
import { isTrackUnavailable } from "./trackAvailability";
import { isContentBlocked, type ContentPrefs } from "./contentFilter";
import type { Track } from "../types";

export interface MixedPlaylist {
  playlistId: string;
  offset: number;
  total?: number;
  hasMore: boolean;
  order?: string;
  direction?: string;
  remote: Track[];
  local: Track[];
  shuffle: boolean;
}

const BATCH_SIZE = 50;

export function inPlaylistOrder<T extends Track>(tracks: T[]): T[] {
  return [...tracks].sort(
    (a, b) => (a._playlistOrder ?? 0) - (b._playlistOrder ?? 0),
  );
}

export async function nextMixedBatch(
  cursor: MixedPlaylist,
  prefs: ContentPrefs,
  random = Math.random,
  stillCurrent = () => true,
) {
  const eligible = (t: Track) =>
    !isTrackUnavailable(t) && !isContentBlocked(t, prefs);
  const next = {
    ...cursor,
    remote: cursor.remote.filter(eligible),
    local: cursor.local.filter(eligible),
  };
  while (
    next.hasMore &&
    (next.total === undefined || next.remote.length < BATCH_SIZE)
  ) {
    if (!stillCurrent()) return { tracks: [], next: null };
    const page = await getPlaylistTracksPage(
      next.playlistId,
      next.offset,
      BATCH_SIZE,
      next.order,
      next.direction,
    );
    const indexed = page.items.map((t, index) => ({
      ...t,
      _playlistOrder: next.offset + index,
    }));
    next.offset += page.items.length;
    next.total = page.totalNumberOfItems;
    next.hasMore = page.items.length > 0 && next.offset < next.total;
    next.remote.push(...indexed.filter(eligible));
  }

  // Draw without replacement over the whole playlist. Unloaded TIDAL entries
  // count in the denominator but need no metadata until their page is used.
  const tracks: Track[] = [];
  const unseen = next.hasMore
    ? Math.max(0, (next.total ?? 0) - next.offset)
    : 0;
  while (
    tracks.length < BATCH_SIZE &&
    (next.remote.length || next.local.length)
  ) {
    const remaining = next.remote.length + unseen + next.local.length;
    const pickLocal =
      !next.remote.length ||
      (next.shuffle && random() * remaining < next.local.length);
    const pool = pickLocal ? next.local : next.remote;
    const index = next.shuffle ? Math.floor(random() * pool.length) : 0;
    tracks.push(pool.splice(index, 1)[0]);
  }
  return {
    tracks,
    next: next.hasMore || next.remote.length || next.local.length ? next : null,
  };
}
