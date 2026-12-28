import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { protocolFromSource } from './core/parse';
import type { AppState, Protocol, Run, Screen } from './core/types';
import { FIRST_RELEASE_BUILTINS } from './data/builtins';
import { bridgeCall } from './glasses/queue';

const KEY = 'lab-protocols/v1';

interface Saved {
  version: 1;
  protocols: Protocol[];
  runs: Record<string, Run>;
  screen: Screen;
  values?: Record<string, string[]>;
  builtins?: string[];
}

export interface Storage {
  load(): Promise<AppState | undefined>;
  save(state: AppState): void;
  /** Writes any pending change now (before the app is backgrounded or closed). */
  flush(): void;
}

export function decode(raw: string | null | undefined): AppState | undefined {
  if (!raw) return undefined;
  try {
    const data = JSON.parse(raw) as Partial<Saved>;
    if (data.version !== 1 || !Array.isArray(data.protocols)) return undefined;
    return {
      // The text is the source of truth: re-reading it picks up anything a newer app version understands.
      protocols: data.protocols
        .filter((p) => p && typeof p.source === 'string' && typeof p.id === 'string')
        .map((p) => protocolFromSource(p.source, p.updatedAt ?? 0, p)),
      runs: data.runs ?? {},
      values: data.values ?? {},
      builtins: data.builtins ?? FIRST_RELEASE_BUILTINS,
      screen: data.screen ?? { kind: 'library', page: 0 },
    };
  } catch {
    return undefined;
  }
}

export function encode(state: AppState): string {
  const saved: Saved = {
    version: 1,
    // Steps are rebuilt from the text on load, so only the text is stored.
    protocols: state.protocols.map((p) => ({ ...p, steps: [], materials: [] })),
    runs: state.runs,
    screen: state.screen,
    values: state.values,
    builtins: state.builtins,
  };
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
 * own localStorage does not reliably survive there), mirrored to localStorage.
 * Writes are debounced, and go through the same queue as display updates because the
 * glasses link does not tolerate concurrent calls.
 */
export function createStorage(bridge: EvenAppBridge | undefined): Storage {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: string | undefined;
  let written: string | undefined;

  const flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (latest === undefined || latest === written) return;
    const value = latest;
    written = value;
    writeLocal(value);
    if (bridge) {
      void bridgeCall(() => bridge.setLocalStorage(KEY, value)).catch(() => {
        // Not stored on the phone: make sure the next change (or flush) tries again.
        if (written === value) written = undefined;
      });
    }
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
          const fromBridge = decode(await bridgeCall(() => bridge.getLocalStorage(KEY)));
          if (fromBridge) return fromBridge;
        } catch {
          /* fall through to the local copy */
        }
      }
      return decode(readLocal());
    },
    save(state) {
      latest = encode(state);
      if (timer === undefined) timer = setTimeout(flush, 800);
    },
    flush,
  };
}
