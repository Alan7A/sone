import { useEffect } from "react";
import { useStore } from "jotai";
import { mixedPlaylistAtom, queueAtom } from "../atoms/playback";
import { useToast } from "../contexts/ToastContext";

/** Keep a little audio queued ahead of the listener without draining the pager. */
export function useMixedPlaylistRefill(refill: () => Promise<void>) {
  const store = useStore();
  const { showToast } = useToast();
  useEffect(() => {
    let active = true;
    let busy = false;
    const check = async () => {
      const cursor = store.get(mixedPlaylistAtom);
      if (!active || busy || !cursor || store.get(queueAtom).length > 10)
        return;
      busy = true;
      try {
        await refill();
      } catch {
        if (active && store.get(mixedPlaylistAtom) === cursor)
          showToast(
            "Couldn't load the next playlist tracks. Skipping forward will retry.",
            "info",
          );
      } finally {
        busy = false;
        if (active && store.get(mixedPlaylistAtom) !== cursor) void check();
      }
    };
    const unqueue = store.sub(queueAtom, () => void check());
    const unplan = store.sub(mixedPlaylistAtom, () => void check());
    void check();
    return () => {
      active = false;
      unqueue();
      unplan();
    };
  }, [store, refill, showToast]);
}
