import { invoke } from "@tauri-apps/api/core";
import { atomWithStorage } from "jotai/utils";
import type { Track } from "../types";

export const localLinksAtom = atomWithStorage<Record<string, number[]>>(
  "sone.localPlaylistLinks.v1",
  {},
  undefined,
  { getOnInit: true },
);

export function playlistLinkKey(userId: number, playlistId: string | number) {
  return `${userId}/${playlistId}`;
}

interface LocalMetadata {
  id: number;
  title: string;
  artist: string | null;
  album: string | null;
  duration: number;
  hasCover: boolean;
  available: boolean;
}

export async function listLocalTracks(): Promise<Track[]> {
  const files = await invoke<LocalMetadata[]>("list_local_files");
  return files.map((f) => ({
    itemType: "local",
    id: f.id,
    title: f.title,
    artist: f.artist ? { id: 0, name: f.artist } : undefined,
    album: {
      id: 0,
      title: f.album ?? "",
      cover: f.hasCover ? `sone-cover:${f.id}` : undefined,
    },
    duration: f.duration,
    streamReady: f.available,
  }));
}
