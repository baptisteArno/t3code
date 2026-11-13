import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";
import { SavedClientSettings } from "@t3tools/shared/clientSettingsFile";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

// Older Cadence builds stored this switch under a different name.
const StoredClientSettings = Schema.Struct({
  ...SavedClientSettings.fields,
  notifyOnlyWhenNeeded: Schema.optionalKey(Schema.Unknown),
  notificationsOnlyWhenNeeded: Schema.optionalKey(Schema.Unknown),
});

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  const stored = getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, StoredClientSettings);
  if (!stored) return null;
  const { notifyOnlyWhenNeeded, ...settings } = stored;
  return {
    ...settings,
    notificationsOnlyWhenNeeded:
      typeof settings.notificationsOnlyWhenNeeded === "boolean"
        ? settings.notificationsOnlyWhenNeeded
        : notifyOnlyWhenNeeded === true,
  };
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
