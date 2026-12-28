import { protocolFromSource } from './core/parse';
import type { AppState, Protocol } from './core/types';

/**
 * State in a form that can cross a page boundary as JSON: protocols are reduced to their
 * text (steps are rebuilt from it), everything else is kept as it is.
 */
export interface Snapshot {
  savedAt: number;
  protocols: Pick<Protocol, 'id' | 'source' | 'updatedAt' | 'builtin'>[];
  rest: Omit<AppState, 'protocols'>;
}

export function takeSnapshot(state: AppState, now: number): Snapshot {
  const { protocols, ...rest } = state;
  return {
    savedAt: now,
    protocols: protocols.map(({ id, source, updatedAt, builtin }) => (builtin ? { id, source, updatedAt, builtin } : { id, source, updatedAt })),
    rest,
  };
}

/** Rebuilds state from a snapshot; undefined if it is not one. The caller normalizes the result. */
export function restoreSnapshot(value: unknown): { state: AppState; savedAt: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const snapshot = value as Partial<Snapshot>;
  if (typeof snapshot.savedAt !== 'number' || !Array.isArray(snapshot.protocols) || !snapshot.rest || typeof snapshot.rest !== 'object') {
    return undefined;
  }
  const protocols = snapshot.protocols
    .filter((p) => p && typeof p.id === 'string' && typeof p.source === 'string')
    .map((p) => protocolFromSource(p.source, p.updatedAt ?? 0, p));
  return { state: { ...(snapshot.rest as Omit<AppState, 'protocols'>), protocols }, savedAt: snapshot.savedAt };
}
