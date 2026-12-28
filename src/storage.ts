import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import type { AppState, Protocol, Run, Screen } from './core/types';

const KEY = 'lab-protocols/v1';

interface Saved {
  version: 1;
  protocols: Protocol[];
  runs: Record<string, Run>;
  screen: Screen;
}

export interface Storage {
  load(): Promise<AppState | undefined>;
  save(state: AppState): void;
}

function decode(raw: string | null | undefined): AppState | undefined {
  if (!raw) return undefined;
  try {
    const data = JSON.parse(raw) as Partial<Saved>;
    if (data.version !== 1 || !Array.isArray(data.protocols)) return undefined;
    return {
      protocols: data.protocols,
      runs: data.runs ?? {},
      screen: data.screen ?? { kind: 'library', page: 0 },
    };
  } catch {
    return undefined;
  }
}

function encode(state: AppState): string {
  const saved: Saved = { version: 1, protocols: state.protocols, runs: state.runs, screen: state.screen };
  return JSON.stringify(saved);
}

function readLocal(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function writeLocal(value: string): void {
  try {
    window.localStorage.setItem(KEY, value);
  } catch {
    /* storage unavailable or full: the bridge copy (if any) still holds the data */
  }
}

/**
 * Keeps state in the Even app's per-app storage when running inside it (the WebView's
 * own localStorage is not guaranteed to survive there), mirrored to localStorage.
 * Writes are debounced so a countdown or fast stepping does not hammer the bridge.
 */
export function createStorage(bridge: EvenAppBridge | undefined): Storage {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: string | undefined;
  let written: string | undefined;

  const flush = () => {
    timer = undefined;
    if (latest === undefined || latest === written) return;
    const value = latest;
    written = value;
    writeLocal(value);
    if (bridge) void bridge.setLocalStorage(KEY, value).catch(() => undefined);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  return {
    async load() {
      if (bridge) {
        try {
          const fromBridge = decode(await bridge.getLocalStorage(KEY));
          if (fromBridge) return fromBridge;
        } catch {
          /* fall through to the local copy */
        }
      }
      return decode(readLocal());
    },
    save(state) {
      latest = encode(state);
      if (timer === undefined) timer = setTimeout(flush, 400);
    },
  };
}
