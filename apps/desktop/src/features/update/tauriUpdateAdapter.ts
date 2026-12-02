import { invoke, isTauri } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import type { UpdatePort } from "./updateSession";

export const tauriUpdatePort: UpdatePort = {
  configured: async () => isTauri() && await invoke<boolean>("app_update_configured"),
  check: async () => {
    const update = await check({ timeout: 30_000 });
    if (!update) return null;
    return {
      version: update.version,
      body: update.body,
      download: async (progress) => {
        let received = 0;
        let total: number | undefined;
        await update.download((event) => {
          if (event.event === "Started") total = event.data.contentLength;
          if (event.event === "Progress") received += event.data.chunkLength;
          progress(received, total);
        }, { timeout: 600_000 });
      },
      install: () => update.install(),
      close: () => update.close(),
    };
  },
  prepareInstall: () => invoke<void>("prepare_app_update"),
  restart: relaunch,
};
