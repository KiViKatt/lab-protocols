import { protocolFromSource } from '../core/parse';
import type { Protocol } from '../core/types';
import { JOVE_562 } from './jove562';
import { RECIPES_562 } from './recipes562';
import { STARTER_PROTOCOLS } from './starter';

/** Built-in ids that shipped in the first release; libraries saved by it already hold them. */
export const FIRST_RELEASE_BUILTINS = STARTER_PROTOCOLS.map((p) => p.builtin);

/** Every protocol and recipe that ships with the app, in library order. */
export function builtinProtocols(now: number): Protocol[] {
  return [...JOVE_562, ...RECIPES_562, ...STARTER_PROTOCOLS].map(({ builtin, source }) =>
    protocolFromSource(source, now, { id: builtin, builtin }),
  );
}
