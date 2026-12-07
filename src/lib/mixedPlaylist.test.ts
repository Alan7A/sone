import { describe, expect, it, vi, beforeEach } from "vitest";
import { getPlaylistTracksPage } from "../api/tidal";
import { nextMixedBatch, type MixedPlaylist } from "./mixedPlaylist";
import type { Track } from "../types";

vi.mock("../api/tidal", () => ({ getPlaylistTracksPage: vi.fn() }));
const prefs = { allowAi: true, allowExplicit: true };
const track = (id: number): Track => ({ id, title: String(id), duration: 30 });
const remote = Array.from({ length: 1000 }, (_, i) => track(i + 1));
const start = (): MixedPlaylist => ({
  playlistId: "main",
  offset: 0,
  hasMore: true,
  local: [track(-1), track(-2)],
  remote: [],
  shuffle: true,
});
beforeEach(() => {
  vi.mocked(getPlaylistTracksPage)
    .mockReset()
    .mockImplementation(async (_id, offset = 0, limit = 50) => ({
      items: remote.slice(offset, offset + limit),
      totalNumberOfItems: remote.length,
      limit,
      offset,
    }));
});

describe("mixed playlists", () => {
  it("uses the total population on the first draw with only one page fetched", async () => {
    const { tracks, next } = await nextMixedBatch(start(), prefs, () => 0.01);
    expect(tracks).toHaveLength(50);
    expect(tracks.every((t) => t.id > 0)).toBe(true);
    expect(next?.local).toHaveLength(2);
    expect(getPlaylistTracksPage).toHaveBeenCalledTimes(1);
    expect(getPlaylistTracksPage).toHaveBeenCalledWith(
      "main",
      0,
      50,
      undefined,
      undefined,
    );
    const early = await nextMixedBatch(start(), prefs, () => 0);
    expect(early.tracks.slice(0, 2).map((t) => t.id)).toEqual([-1, -2]);
  });

  it("resumes from a JSON snapshot and deals every entry once", async () => {
    let cursor: MixedPlaylist | null = start();
    const ids: number[] = [];
    while (cursor) {
      const batch = await nextMixedBatch(cursor, prefs, () => 0.46);
      ids.push(...batch.tracks.map((t) => t.id));
      cursor = JSON.parse(JSON.stringify(batch.next));
    }
    expect(ids).toHaveLength(1002);
    expect(new Set(ids)).toEqual(new Set([...remote.map((t) => t.id), -1, -2]));
    expect(getPlaylistTracksPage).toHaveBeenCalledTimes(20);
  });

  it("retains duplicates and appends local files in order after eligible remote tracks", async () => {
    const cursor = {
      ...start(),
      shuffle: false,
      hasMore: false,
      remote: [track(1), track(1), { ...track(2), streamReady: false }],
    };
    const { tracks, next } = await nextMixedBatch(cursor, prefs);
    expect(tracks.map((t) => t.id)).toEqual([1, 1, -1, -2]);
    expect(next).toBeNull();
    expect(getPlaylistTracksPage).not.toHaveBeenCalled();
  });
});
