import { useEffect, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import {
  FileMusic,
  FolderOpen,
  ListEnd,
  ListPlus,
  Play,
  X,
} from "lucide-react";
import { authTokensAtom } from "../atoms/auth";
import {
  listLocalTracks,
  localLinksAtom,
  playlistLinkKey,
} from "../lib/localMusic";
import { usePlaybackActions } from "../hooks/usePlaybackActions";
import { useToast } from "../contexts/ToastContext";
import { getTidalImageUrl, type Track } from "../types";
import TidalImage from "./TidalImage";

export default function LocalFiles({ playlistId }: { playlistId?: string }) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const { showToast } = useToast();
  const [links, setLinks] = useAtom(localLinksAtom);
  const userId = useAtomValue(authTokensAtom)?.user_id;
  const key =
    playlistId && userId ? playlistLinkKey(userId, playlistId) : undefined;
  const { playSingle, addToQueue, playNextInQueue } = usePlaybackActions();

  useEffect(() => {
    let active = true;
    listLocalTracks()
      .then((items) => {
        if (active) setTracks(items);
      })
      .catch(() => {
        if (active) setError("Couldn't load local files");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const update = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setTracks(await listLocalTracks());
    } catch (err) {
      setError(
        typeof err === "object" && err && "message" in err
          ? String(err.message)
          : String(err),
      );
    } finally {
      setBusy(false);
    }
  };

  const select = (replaceId?: number) =>
    update(async () => {
      const result = await invoke<{ ids: number[]; errors: string[] }>(
        "select_local_files",
        { replaceId },
      );
      if (key && !replaceId && result.ids.length) {
        setLinks((prev) => ({
          ...prev,
          [key]: [...new Set([...(prev[key] ?? []), ...result.ids])],
        }));
      }
      setError(result.errors.join("\n"));
    });

  const forget = (id: number) =>
    update(async () => {
      await invoke("forget_local_file", { id });
      setLinks((prev) =>
        Object.fromEntries(
          Object.entries(prev).map(([k, ids]) => [
            k,
            ids.filter((x) => x !== id),
          ]),
        ),
      );
    });

  const action =
    "p-2 rounded-full text-th-text-muted hover:text-th-text-primary hover:bg-th-surface-hover disabled:opacity-40";
  return (
    <section
      aria-label="Local files"
      className={
        playlistId
          ? "mx-8 mb-5 rounded-lg border border-th-inset p-5"
          : "flex-1 overflow-auto page-gradient p-8"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-th-text-primary">
            Local files
          </h2>
          <p className="text-sm text-th-text-muted mt-1">
            {playlistId
              ? "Checked songs play with this playlist on this computer."
              : "Select MP3s from your computer. Link songs from the Local files section of a playlist."}
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => void select()}
          className="inline-flex items-center gap-2 rounded-full bg-th-button px-4 py-2 text-sm font-bold text-th-text-primary disabled:opacity-50"
        >
          <FolderOpen size={17} /> Select MP3s
        </button>
      </div>
      {error && (
        <p
          role="alert"
          className="my-3 whitespace-pre-line text-sm text-th-error"
        >
          {error}
        </p>
      )}
      {!tracks.length && (
        <p className="py-6 text-sm text-th-text-muted">
          {busy ? "Loading…" : "No local files yet"}
        </p>
      )}
      <ul className="mt-4 divide-y divide-th-inset">
        {tracks.map((t) => (
          <li
            key={t.id}
            className="flex items-center gap-3 py-2 text-th-text-primary"
          >
            {key && (
              <input
                type="checkbox"
                aria-label={`Include ${t.title} in this playlist`}
                checked={(links[key] ?? []).includes(t.id)}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setLinks((prev) => ({
                    ...prev,
                    [key]: checked
                      ? [...new Set([...(prev[key] ?? []), t.id])]
                      : (prev[key] ?? []).filter((id) => id !== t.id),
                  }));
                }}
              />
            )}
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-th-surface-hover">
              {t.album?.cover ? (
                <TidalImage
                  src={getTidalImageUrl(t.album.cover)}
                  alt=""
                  className="h-full w-full"
                />
              ) : (
                <FileMusic size={18} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{t.title}</div>
              <div className="truncate text-xs text-th-text-muted">
                {t.streamReady === false
                  ? "File not found"
                  : [t.artist?.name, t.album?.title]
                      .filter(Boolean)
                      .join(" · ")}
              </div>
            </div>
            {t.streamReady === false ? (
              <button
                className={action}
                disabled={busy}
                onClick={() => void select(t.id)}
              >
                Locate file
              </button>
            ) : (
              <>
                <button
                  title="Play now"
                  aria-label={`Play ${t.title}`}
                  className={action}
                  onClick={() => void playSingle(t)}
                >
                  <Play size={16} />
                </button>
                <button
                  title="Play next"
                  aria-label={`Play ${t.title} next`}
                  className={action}
                  onClick={() => {
                    playNextInQueue(t);
                    showToast("Playing next");
                  }}
                >
                  <ListEnd size={17} />
                </button>
                <button
                  title="Add to queue"
                  aria-label={`Add ${t.title} to queue`}
                  className={action}
                  onClick={() => {
                    addToQueue(t);
                    showToast("Added to queue");
                  }}
                >
                  <ListPlus size={18} />
                </button>
              </>
            )}
            {!playlistId && (
              <button
                title="Remove from local library"
                aria-label={`Remove ${t.title} from library`}
                className={action}
                disabled={busy}
                onClick={() => void forget(t.id)}
              >
                <X size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
