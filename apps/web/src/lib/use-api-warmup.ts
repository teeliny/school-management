"use client";

import { useSyncExternalStore } from "react";
import { subscribe, getSnapshot, type WarmupState } from "./warmup-store";

// One shared object: useSyncExternalStore needs the server snapshot to be
// referentially stable, or React warns (and can loop) on hydration.
const SERVER_SNAPSHOT: WarmupState = { status: "idle" };
const getServerSnapshot = () => SERVER_SNAPSHOT;

export function useApiWarmup(): WarmupState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
