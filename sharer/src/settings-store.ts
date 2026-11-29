import { load } from "@tauri-apps/plugin-store";

export async function getStore() {
  // `defaults: {}` seeds no keys — identical runtime behaviour to omitting it,
  // but @tauri-apps/plugin-store's StoreOptions types `defaults` as required.
  return load("auffi-settings.json", { autoSave: true, defaults: {} });
}
