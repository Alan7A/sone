import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import LocalFiles from "./LocalFiles";
import { ToastProvider } from "../contexts/ToastContext";
import { localLinksAtom } from "../lib/localMusic";
import { authTokensAtom } from "../atoms/auth";
import { manualQueueAtom } from "../atoms/playback";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("imports and links MP3s only to the current account and queues without changing membership", async () => {
  const store = createStore();
  store.set(authTokensAtom, {
    access_token: "",
    refresh_token: "",
    token_type: "",
    expires_in: 0,
    user_id: 7,
  });
  let imported = false;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "select_local_files") {
      imported = true;
      return { ids: [-1], errors: [] };
    }
    return imported
      ? [{ id: -1, title: "Bonus", available: true, duration: 90 }]
      : [];
  });
  render(
    <Provider store={store}>
      <ToastProvider>
        <LocalFiles playlistId="main" />
      </ToastProvider>
    </Provider>,
  );
  await screen.findByText("No local files yet");
  fireEvent.click(screen.getByText("Select MP3s"));
  const checkbox = await screen.findByRole("checkbox", {
    name: "Include Bonus in this playlist",
  });
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  expect(store.get(localLinksAtom)["7/main"]).toEqual([-1]);
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: "Play Bonus next" }));
  await waitFor(() =>
    expect(store.get(manualQueueAtom)[0]).toMatchObject({
      id: -1,
      itemType: "local",
    }),
  );
  expect(store.get(localLinksAtom)["7/main"]).toEqual([]);
});
