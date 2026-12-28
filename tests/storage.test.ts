import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { protocolFromSource } from '../src/core/parse';
import type { AppState, Protocol } from '../src/core/types';

type StorageModule = typeof import('../src/storage');

// The bridge call queue is module state. Each test gets its own copy, so a call left
// hanging by one test cannot hold up the next.
let createStorage: StorageModule['createStorage'];
let decode: StorageModule['decode'];
let encode: StorageModule['encode'];
let KEYS: StorageModule['STORAGE_KEYS'];

const T0 = 1_800_000_000_000;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.resetModules();
  ({ createStorage, decode, encode, STORAGE_KEYS: KEYS } = await import('../src/storage'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The Even app's storage, which can be told to misbehave. */
function fakeHost() {
  const host = {
    data: new Map<string, string>(),
    /** Keys of every write attempt, in order. */
    sets: [] as string[],
    gets: [] as string[],
    /** What a write does: store and answer `true`, or fail in one of the ways seen in the SDK. */
    onSet: 'ok' as 'ok' | 'false' | 'reject' | 'hang' | 'null',
    onGet: 'ok' as 'ok' | 'reject' | 'hang' | 'empty',
    /** Number of reads that fail (as `onGetFail`) before reads work again. */
    failGets: 0,
    onGetFail: 'reject' as 'reject' | 'empty',
    setsOf(key: string): number {
      return host.sets.filter((k) => k === key).length;
    },
  };
  const bridge: any = {
    async setLocalStorage(key: string, value: string) {
      host.sets.push(key);
      if (host.onSet === 'reject') throw new Error('host error');
      if (host.onSet === 'hang') return new Promise(() => undefined);
      if (host.onSet === 'false') return false;
      host.data.set(key, value);
      return host.onSet === 'null' ? null : true;
    },
    async getLocalStorage(key: string) {
      host.gets.push(key);
      let mode: string = host.onGet;
      if (host.failGets > 0) {
        host.failGets--;
        mode = host.onGetFail;
      }
      if (mode === 'reject') throw new Error('host not ready');
      if (mode === 'hang') return new Promise(() => undefined);
      if (mode === 'empty') return '';
      return host.data.get(key) ?? '';
    },
  };
  return { host, bridge };
}

/** The WebView's own localStorage (the mirror). Returns the map so a test can wipe it. */
function fakeWebViewStorage(): Map<string, string> {
  const local = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => local.get(key) ?? null, setItem: (key: string, value: string) => void local.set(key, value) },
    addEventListener() {},
  });
  vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
  return local;
}

const protocol = (id: string): Protocol => protocolFromSource(`# ${id}\n1. Step one\n2. Step two\n3. Step three\n4. Step four`, T0, { id });

/** Only the fields storage itself cares about are real; the rest stands for "whatever AppState holds". */
function makeState(protocols: Protocol[], session: Record<string, unknown> = {}): AppState {
  return { protocols, builtins: [], runs: {}, values: {}, screen: { kind: 'home' }, ...session } as unknown as AppState;
}

const atStep = (state: AppState, id: string, stepIndex: number): AppState =>
  ({ ...state, runs: { ...state.runs, [id]: { protocolId: id, stepIndex } } }) as unknown as AppState;

const stepOf = (state: AppState | undefined, id: string): number | undefined =>
  (state?.runs as Record<string, { stepIndex: number }> | undefined)?.[id]?.stepIndex;

const ids = (state: AppState | undefined): string[] => (state?.protocols ?? []).map((p) => p.id);

/** One run of the page: creates the storage and loads, as main.ts does. */
async function boot(bridge: unknown, options: { onNewer?: boolean } = {}) {
  const problems: string[] = [];
  const newer: AppState[] = [];
  const storage = createStorage(bridge as never, (message) => problems.push(message), options.onNewer ? (state) => newer.push(state) : undefined);
  const loading = storage.load();
  await run(7000);
  const loaded = await loading;
  return { storage, loaded, problems, newer };
}

/** A first session that leaves the user's own protocol and a run at step 2 in the Even app. */
async function savedSession(bridge: unknown) {
  const first = await boot(bridge);
  const state = atStep(makeState([protocol('mine'), protocol('builtin-a')]), 'mine', 2);
  first.storage.save(state);
  await run(1000);
  return state;
}

const hostState = (host: { data: Map<string, string> }): AppState | undefined =>
  decode({ library: host.data.get(KEYS.library), session: host.data.get(KEYS.session), legacy: host.data.get(KEYS.legacy) });

describe('storage: what is stored', () => {
  it('keeps every field of the state, including ones added later, through a save and a load', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    const state = makeState([protocol('mine')], {
      values: { mine: ['8'] },
      scales: { mine: 2 },
      quickTimers: [{ id: 't1', label: 'Spin', seconds: 300 }],
      events: [{ id: 'e1', date: '2027-01-15', title: 'Feed' }],
      recent: ['mine'],
      settings: { handsFree: true, headSensitivity: 1.2 },
      history: [{ protocolId: 'mine', finishedAt: T0 }],
      somethingNotInventedYet: { nested: [1, 2, 3] },
    });
    a.storage.save(state);
    await run(1000);

    const b = await boot(bridge);
    expect(b.loaded.problem).toBeUndefined();
    const { protocols, ...rest } = b.loaded.state as unknown as Record<string, unknown>;
    const { protocols: _original, ...expected } = state as unknown as Record<string, unknown>;
    expect(rest).toEqual(expected);
    expect((protocols as Protocol[]).map((p) => [p.id, p.steps.length])).toEqual([['mine', 4]]);
    expect(host.data.has(KEYS.legacy)).toBe(false);
  });

  it('does not judge the shape of session fields: that is left to normalize()', () => {
    const library = encode(makeState([protocol('mine')])).library;
    const session = JSON.stringify({ version: 2, savedAt: 5, session: { runs: 'not an object', screen: 7, settings: null } });
    const state = decode({ library, session }) as unknown as Record<string, unknown>;
    expect(state.runs).toBe('not an object');
    expect(state.screen).toBe(7);
    expect(state.settings).toBeNull();
    // Only "is it an object at all" is checked.
    expect(decode({ session: JSON.stringify({ version: 2, savedAt: 5, session: [1, 2] }) })).toBeUndefined();
  });

  it('stores a protocol as its text only, and rebuilds the steps on load', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    const builtin = protocolFromSource('# Kit\n1. Wait 5 min', T0, { id: 'kit', builtin: 'kit' });
    a.storage.save(makeState([protocol('mine'), builtin], { builtins: ['kit'] }));
    await run(1000);
    const saved = JSON.parse(host.data.get(KEYS.library)!);
    expect(saved.library.protocols).toEqual([
      { id: 'mine', source: protocol('mine').source, updatedAt: T0 },
      { id: 'kit', source: builtin.source, updatedAt: T0, builtin: 'kit' },
    ]);
    expect(saved.library.builtins).toEqual(['kit']);
    expect(saved.savedAt).toBeGreaterThanOrEqual(T0);
    const back = hostState(host)!;
    expect(back.protocols[1].steps[0].timer).toEqual({ seconds: 300, rounds: 1 });
    expect(back.protocols[1].builtin).toBe('kit');
  });

  it('rewrites only the small session value on a tap, and the library only when a protocol changes', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    // A library the size of a real one (the built-ins alone are about 20,000 characters).
    const big = Array.from({ length: 12 }, (_, i) =>
      protocolFromSource(`# Protocol ${i}\n${Array.from({ length: 40 }, (_x, k) => `${k + 1}. Do step ${k + 1} of protocol ${i} carefully`).join('\n')}`, T0, { id: `p${i}` }),
    );
    let state = makeState(big);
    a.storage.save(state);
    await run(1000);
    expect(host.setsOf(KEYS.library)).toBe(1);
    expect(host.data.get(KEYS.library)!.length).toBeGreaterThan(15_000);

    for (let tap = 1; tap <= 5; tap++) {
      state = atStep(state, 'p3', tap);
      a.storage.save(state);
      await run(1000);
    }
    expect(host.setsOf(KEYS.library)).toBe(1); // before the split every tap rewrote all of it
    expect(host.setsOf(KEYS.session)).toBe(6);
    expect(host.data.get(KEYS.session)!.length).toBeLessThan(500);
    expect(stepOf(hostState(host), 'p3')).toBe(5);

    // The same protocols in a new array (as normalize() can produce) are not a change either.
    state = { ...state, protocols: [...state.protocols] };
    a.storage.save(state);
    await run(1000);
    expect(host.setsOf(KEYS.library)).toBe(1);

    state = { ...state, protocols: [...state.protocols, protocol('added')] };
    a.storage.save(state);
    await run(1000);
    expect(host.setsOf(KEYS.library)).toBe(2);
    expect(ids(hostState(host))).toContain('added');
  });

  it('reads a library saved by an earlier version from the old key, and moves it to the new keys on the first save', async () => {
    const { host, bridge } = fakeHost();
    const legacy = JSON.stringify({
      version: 1,
      protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min\n2. Mix', updatedAt: 1 }],
      runs: { 'x-1': { protocolId: 'x-1', stepIndex: 1 } },
      values: { 'x-1': ['7'] },
      screen: { kind: 'library', page: 0 },
    });
    host.data.set(KEYS.legacy, legacy);

    const a = await boot(bridge);
    expect(a.loaded.problem).toBeUndefined();
    const state = a.loaded.state!;
    expect(ids(state)).toEqual(['x-1']);
    expect(state.protocols[0].steps).toHaveLength(2);
    expect(stepOf(state, 'x-1')).toBe(1);
    expect(state.values).toEqual({ 'x-1': ['7'] });
    expect(state.builtins.length).toBeGreaterThan(0); // the first release's set
    expect(host.sets).toEqual([]); // loading alone writes nothing

    a.storage.save(atStep(state, 'x-1', 2));
    await run(1000);
    expect(host.data.get(KEYS.legacy)).toBe(legacy); // left in place, untouched
    const b = await boot(bridge);
    expect(ids(b.loaded.state)).toEqual(['x-1']);
    expect(stepOf(b.loaded.state, 'x-1')).toBe(2); // the new keys win over the old one from now on
  });

  it('still decodes a plain old-format string, and what encode() produces', () => {
    const state = atStep(makeState([protocol('mine')], { values: { mine: ['8'] } }), 'mine', 3);
    const back = decode(encode(state))!;
    expect(ids(back)).toEqual(['mine']);
    expect(stepOf(back, 'mine')).toBe(3);
    expect(back.values).toEqual({ mine: ['8'] });
    const old = decode(JSON.stringify({ version: 1, protocols: [{ id: 'x-1', source: '# X\n1. Mix', updatedAt: 1 }], runs: {}, screen: { kind: 'library', page: 0 } }))!;
    expect(ids(old)).toEqual(['x-1']);
    expect(decode('not json')).toBeUndefined();
    expect(decode('')).toBeUndefined();
    expect(decode(undefined)).toBeUndefined();
  });

  it('gives a session whose library is gone the built-in library instead of dropping the session', () => {
    const state = decode({ session: encode(makeState([], { settings: { handsFree: true } })).session })!;
    expect(state.protocols.length).toBeGreaterThan(0);
    expect(state.protocols.every((p) => !!p.builtin)).toBe(true);
    expect(state.builtins).toEqual(state.protocols.map((p) => p.builtin));
    expect(state.settings).toEqual({ handsFree: true });
  });
});

describe('storage: saved data that cannot be read at start', () => {
  it('asks again when the Even app rejects the first reads', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 2;
    const b = await boot(bridge);
    expect(b.loaded.problem).toBeUndefined();
    expect(ids(b.loaded.state)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(b.loaded.state, 'mine')).toBe(2);
  });

  it('reports the failed read, and takes the saved data over before the first write instead of overwriting it', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);

    // The page is reloaded; the WebView kept nothing, and the Even app does not answer the read:
    // not the three reads at start, and not the two re-reads storage makes by itself in the first seconds.
    host.failGets = 5;
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();
    expect(b.loaded.problem).toMatch(/could not be read/);

    // The app starts on the built-ins, and the user taps once.
    host.sets.length = 0;
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 0));
    await run(1000);

    // Before the fix that tap replaced the library in the Even app: the user's protocol and run were gone.
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
    expect(stepOf(hostState(host), 'mine')).toBe(2);
    expect(host.sets).toEqual([]);
    // The app is told to switch to what was saved.
    const adopted = b.newer[b.newer.length - 1];
    expect(ids(adopted)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(adopted, 'mine')).toBe(2);

    // From there on saving works as usual.
    b.storage.save(atStep(adopted, 'mine', 3));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(3);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
  });

  it('catches an empty answer that was really a failed read the same way', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 3;
    host.onGetFail = 'empty'; // the SDK answers '' when the Even app replies with nothing
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();

    host.sets.length = 0;
    b.storage.save(makeState([protocol('builtin-a')]));
    await run(1000);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
    expect(ids(b.newer[b.newer.length - 1])).toEqual(['mine', 'builtin-a']);
  });

  it('without onNewer keeps the saved data through further saves and hands it out on the next reload()', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 3;
    const b = await boot(bridge); // exactly as main.ts creates it: no onNewer
    host.sets.length = 0;
    b.storage.save(makeState([protocol('builtin-a')]));
    await run(1000);
    // The app does not know yet and keeps saving the state it started with.
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    b.storage.flush();
    await run(1000);
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 2));
    await run(60_000);
    expect(host.sets).toEqual([]);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
    expect(stepOf(hostState(host), 'mine')).toBe(2);
    // The user is told once that what they see is about to be replaced.
    expect(b.problems).toHaveLength(1);
    expect(b.problems[0]).toMatch(/found in the Even app/);

    const reloading = b.storage.reload();
    await run(100);
    const newer = await reloading;
    expect(ids(newer)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(newer, 'mine')).toBe(2);
    expect(stepOf(newer, 'builtin-a')).toBeUndefined();

    // Handed out once; from there on saving works as usual.
    const again = b.storage.reload();
    await run(100);
    expect(await again).toBeUndefined();
    b.storage.save(atStep(newer!, 'mine', 3));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(3);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
  });

  it('without onNewer still saves the part that was not found late', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.data.delete(KEYS.session); // only the library is in the Even app
    host.failGets = 3;
    const b = await boot(bridge);
    host.sets.length = 0;

    // Three taps on a built-in before anything tells the app about the saved library.
    for (let tap = 1; tap <= 3; tap++) {
      b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', tap));
      await run(1000);
    }
    expect(host.setsOf(KEYS.library)).toBe(0);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
    expect(stepOf(hostState(host), 'builtin-a')).toBe(3); // progress is not held back with the library

    const reloading = b.storage.reload();
    await run(100);
    const newer = await reloading;
    expect(ids(newer)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(newer, 'builtin-a')).toBe(3);
  });

  it('finds a library saved by an earlier version before the first write when the old key could not be read at start', async () => {
    const { host, bridge } = fakeHost();
    const legacy = JSON.stringify({
      version: 1,
      protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min\n2. Mix', updatedAt: 1 }],
      runs: { 'x-1': { protocolId: 'x-1', stepIndex: 1 } },
      screen: { kind: 'library', page: 0 },
    });
    host.data.set(KEYS.legacy, legacy);
    host.failGets = 3;
    host.onGetFail = 'empty'; // every key looks empty, exactly like a first start
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();

    // The app starts on the built-ins and the user taps.
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    await run(1000);
    // Before the fix the built-ins were written to the new keys, which hide the old key for good.
    const adopted = b.newer[b.newer.length - 1];
    expect(ids(adopted)).toEqual(['x-1']);
    expect(stepOf(adopted, 'x-1')).toBe(1);

    b.storage.save(atStep(adopted, 'x-1', 2));
    await run(1000);
    expect(host.data.get(KEYS.legacy)).toBe(legacy);
    const c = await boot(bridge);
    expect(ids(c.loaded.state)).toEqual(['x-1']);
    expect(stepOf(c.loaded.state, 'x-1')).toBe(2);
  });

  it('an empty answer to reload() does not let the first write skip the re-read', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    // The Even app answers '' to the three reads at start and to the two reads of the
    // reload() that main.ts fires when the app comes to the foreground. Then it works.
    host.failGets = 5;
    host.onGetFail = 'empty';
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();
    const reloading = b.storage.reload();
    await run(100);
    expect(await reloading).toBeUndefined();
    expect(host.failGets).toBe(0);

    host.sets.length = 0;
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    await run(1000);
    // Before the fix the reload() counted as the check, and this tap wrote the built-ins over everything.
    expect(host.sets).toEqual([]);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
    expect(stepOf(hostState(host), 'mine')).toBe(2);
    const adopted = b.newer[b.newer.length - 1];
    expect(ids(adopted)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(adopted, 'mine')).toBe(2);
  });

  it('a library under the old key is still found when reload() ran before the first change', async () => {
    const { host, bridge } = fakeHost();
    const legacy = JSON.stringify({
      version: 1,
      protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min\n2. Mix', updatedAt: 1 }],
      runs: { 'x-1': { protocolId: 'x-1', stepIndex: 1 } },
    });
    host.data.set(KEYS.legacy, legacy); // what the installed release wrote
    host.failGets = 5; // rejected at start and at the two re-reads that follow by themselves, fine afterwards
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();
    expect(b.loaded.problem).toMatch(/could not be read/);

    // The new keys are read, and are truly empty. That says nothing about the old one.
    const reloading = b.storage.reload();
    await run(100);
    expect(await reloading).toBeUndefined();

    host.sets.length = 0;
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    await run(1000);
    // Before the fix the built-ins went to the new keys, which hide the old key at every later start.
    expect(host.sets).toEqual([]);
    const adopted = b.newer[b.newer.length - 1];
    expect(ids(adopted)).toEqual(['x-1']);
    expect(stepOf(adopted, 'x-1')).toBe(1);

    b.storage.save(atStep(adopted, 'x-1', 2));
    await run(1000);
    const c = await boot(bridge);
    expect(ids(c.loaded.state)).toEqual(['x-1']);
    expect(stepOf(c.loaded.state, 'x-1')).toBe(2);
  });

  it('does not write while the old key cannot be read either', async () => {
    const { host, bridge } = fakeHost();
    host.data.set(KEYS.legacy, JSON.stringify({ version: 1, protocols: [{ id: 'x-1', source: '# X\n1. Mix', updatedAt: 1 }] }));
    host.failGets = 3;
    host.onGetFail = 'empty';
    const b = await boot(bridge);
    const get = bridge.getLocalStorage;
    bridge.getLocalStorage = (key: string) => (key === KEYS.legacy ? Promise.reject(new Error('host error')) : get(key));
    host.sets.length = 0;
    b.storage.save(makeState([protocol('builtin-a')]));
    await run(60_000);
    expect(host.sets).toEqual([]);
  });

  it('writes nothing while the Even app copy still cannot be read, and says so once', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.onGet = 'reject';
    const b = await boot(bridge);
    expect(b.loaded.problem).toBeDefined();
    host.sets.length = 0;
    b.storage.save(makeState([protocol('builtin-a')]));
    await run(60_000);
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    await run(60_000);
    expect(host.sets).toEqual([]);
    expect(b.problems).toHaveLength(1);
    expect(b.problems[0]).toMatch(/not being saved/);

    // Once it answers, the saved data is found and kept.
    host.onGet = 'ok';
    b.storage.flush();
    await run(1000);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
  });

  it('does not repeat a read that timed out, so start-up is held for one time limit at most', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.gets.length = 0;
    host.onGet = 'hang';
    const storage = createStorage(bridge);
    let loaded: unknown;
    void storage.load().then((result) => (loaded = result));
    await run(6100);
    expect(loaded).toMatchObject({ problem: expect.stringMatching(/could not be read/) });
    expect(host.gets).toHaveLength(1);
  });

  it('copies a saved value it cannot decode to a backup key before replacing it', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    const damaged = host.data.get(KEYS.library)!.slice(0, 200); // cut off mid-write
    host.data.set(KEYS.library, damaged);

    const b = await boot(bridge);
    expect(b.loaded.problem).toMatch(/damaged/);
    // The session is intact; its library falls back to the built-ins.
    expect(b.loaded.state!.protocols.every((p) => !!p.builtin)).toBe(true);

    b.storage.save(makeState([protocol('fresh')]));
    await run(1000);
    expect(host.data.get(`${KEYS.library}.bak`)).toBe(damaged);
    expect(host.sets.indexOf(`${KEYS.library}.bak`)).toBeLessThan(host.sets.lastIndexOf(KEYS.library));
    expect(ids(hostState(host))).toEqual(['fresh']);
  });

  it('backs up a value that turns out damaged on a later reload() before writing over it', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    const state = makeState([protocol('mine')]);
    a.storage.save(state);
    await run(1000);
    host.data.set(KEYS.library, '{"version":2,"library":{"protocols":[{"id":"oth');
    const reloading = a.storage.reload();
    await run(100);
    expect(await reloading).toBeUndefined();

    a.storage.save({ ...state, protocols: [...state.protocols, protocol('added')] });
    await run(1000);
    expect(host.data.get(`${KEYS.library}.bak`)).toBe('{"version":2,"library":{"protocols":[{"id":"oth');
    expect(ids(hostState(host))).toEqual(['mine', 'added']);
  });

  it('does not replace the damaged value while the backup cannot be written', async () => {
    const { host, bridge } = fakeHost();
    host.data.set(KEYS.library, '{"version":2,"library":');
    const b = await boot(bridge);
    host.onSet = 'false';
    b.storage.save(makeState([protocol('fresh')]));
    await run(60_000);
    expect(host.data.get(KEYS.library)).toBe('{"version":2,"library":');
    expect(host.sets.every((key) => key === `${KEYS.library}.bak`)).toBe(true);
  });

  it('checks an untouched first start once before writing, then writes', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    expect(a.loaded).toEqual({});
    host.gets.length = 0;
    a.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
    await run(1000);
    // Each value once, and the key of earlier versions once: an empty answer at start may have been a failed read.
    const once = [KEYS.library, KEYS.legacy, KEYS.session];
    expect(host.gets).toEqual(once);
    expect(stepOf(hostState(host), 'builtin-a')).toBe(1);
    a.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 2));
    await run(1000);
    // The old key is asked only before the first write. The value itself is read before every
    // write: another copy of the page may have written it meanwhile.
    expect(host.gets).toEqual([...once, KEYS.session]);
  });
});

describe('storage: writes the Even app does not take', () => {
  it('tries a refused write again after 2, 4 and 8 s, reports it once, and keeps trying every 20 s', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = makeState([protocol('mine')]);
    a.storage.save(state);
    await run(1000);
    expect(a.problems).toEqual([]);

    host.onSet = 'false'; // setLocalStorage resolves false
    host.sets.length = 0;
    const attempts: number[] = [];
    const set = bridge.setLocalStorage;
    const t0 = Date.now();
    bridge.setLocalStorage = (key: string, value: string) => {
      attempts.push(Date.now() - t0);
      return set(key, value);
    };
    state = atStep(state, 'mine', 1);
    a.storage.save(state);
    await run(60_000);
    // Before the fix: one attempt, counted as stored. Later: four, and then nothing until the next change.
    expect(attempts).toEqual([800, 2800, 6800, 14_800, 34_800, 54_800]);
    expect(a.problems).toHaveLength(1);
    expect(a.problems[0]).toMatch(/not being saved/);

    // The next change starts over with the quick attempts, without a second message.
    attempts.length = 0;
    state = atStep(state, 'mine', 2);
    a.storage.save(state);
    await run(16_000);
    expect(attempts).toHaveLength(4);
    expect(a.problems).toHaveLength(1);
    expect(stepOf(hostState(host), 'mine')).toBeUndefined();
  });

  it('stores the pending change on flush() once the Even app takes writes again, and reports a later outage anew', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = makeState([protocol('mine')]);
    a.storage.save(state);
    await run(1000);
    host.onSet = 'false';
    state = atStep(state, 'mine', 1);
    a.storage.save(state);
    await run(60_000);
    expect(a.problems).toHaveLength(1);

    host.onSet = 'ok';
    a.storage.flush();
    await run(100);
    expect(stepOf(hostState(host), 'mine')).toBe(1);
    const b = await boot(bridge);
    expect(stepOf(b.loaded.state, 'mine')).toBe(1); // before the fix a reload came back without the run

    host.onSet = 'reject';
    a.storage.save(atStep(state, 'mine', 2));
    await run(60_000);
    expect(a.problems).toHaveLength(2);
  });

  it('reports the outage even while changes keep coming', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = makeState([protocol('mine')]);
    a.storage.save(state);
    await run(1000);
    expect(a.problems).toEqual([]);

    // The Even app refuses writes for five minutes. The user steps on every 10 s, and
    // main.ts flushes on every step, so no run of retries ever gets to its end.
    host.onSet = 'false';
    host.sets.length = 0;
    for (let tap = 1; tap <= 30; tap++) {
      state = atStep(state, 'mine', tap);
      a.storage.save(state);
      a.storage.flush();
      await run(10_000);
      // Before the fix: 90 attempts, no report until 14 s after the last change.
      if (tap === 1) expect(a.problems).toHaveLength(1);
    }
    expect(host.sets.length).toBeGreaterThan(60);
    expect(a.problems).toHaveLength(1); // once, not on every change
    expect(a.problems[0]).toMatch(/not being saved/);

    // Stored again: a later outage is reported anew.
    host.onSet = 'ok';
    a.storage.flush();
    await run(100);
    expect(stepOf(hostState(host), 'mine')).toBe(30);
    host.onSet = 'false';
    for (let tap = 31; tap <= 33; tap++) {
      state = atStep(state, 'mine', tap);
      a.storage.save(state);
      a.storage.flush();
      await run(10_000);
    }
    expect(a.problems).toHaveLength(2);
  });

  it('does not report two failed attempts followed by a stored one', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = makeState([protocol('mine')]);
    // Twice: two failures, then stored. Four failures in all, but never three in a row.
    for (let tap = 1; tap <= 2; tap++) {
      host.onSet = 'false';
      state = atStep(state, 'mine', tap);
      a.storage.save(state);
      await run(800 + 2000); // the first attempt and the retry 2 s later
      host.onSet = 'ok';
      await run(4000);
      expect(stepOf(hostState(host), 'mine')).toBe(tap);
    }
    expect(a.problems).toEqual([]);
  });

  it('retries without waiting for a change when the write only failed for a moment', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    host.onSet = 'reject';
    a.storage.save(atStep(makeState([protocol('mine')]), 'mine', 1));
    await run(1000);
    host.onSet = 'ok';
    await run(2000);
    expect(stepOf(hostState(host), 'mine')).toBe(1);
    expect(a.problems).toEqual([]);
  });

  it('counts only an explicit false as refused (the Even app may confirm with something else)', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    host.onSet = 'null';
    a.storage.save(atStep(makeState([protocol('mine')]), 'mine', 1));
    await run(60_000);
    expect(host.sets).toEqual([KEYS.library, KEYS.session]); // one write each, no retries
    expect(a.problems).toEqual([]);
  });
});

describe('storage: two copies of the data', () => {
  it('loads the WebView mirror when it holds a later version than the Even app (the last write did not get through)', async () => {
    fakeWebViewStorage();
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = makeState([protocol('mine')]);
    a.storage.save(state);
    await run(1000);
    host.onSet = 'hang'; // link busy, or the page is closed before the write goes out
    for (let tap = 1; tap <= 5; tap++) {
      state = atStep(state, 'mine', tap);
      a.storage.save(state);
      await run(1000);
    }
    expect(stepOf(hostState(host), 'mine')).toBeUndefined();

    host.onSet = 'ok';
    vi.resetModules();
    ({ createStorage } = await import('../src/storage'));
    const b = await boot(bridge);
    expect(stepOf(b.loaded.state, 'mine')).toBe(5); // before the fix: back at the start
    expect(b.loaded.problem).toBeUndefined();

    // The first save of the new session brings the Even app up to date.
    b.storage.save(atStep(b.loaded.state!, 'mine', 6));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(6);
  });

  it('loads the Even app copy when it is the newer one', async () => {
    const local = fakeWebViewStorage();
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    const state = makeState([protocol('mine')]);
    a.storage.save(atStep(state, 'mine', 1));
    await run(1000);
    const stale = new Map(local);
    a.storage.save(atStep(state, 'mine', 4));
    await run(1000);
    local.clear();
    for (const [key, value] of stale) local.set(key, value); // the WebView lost its latest write

    const b = await boot(bridge);
    expect(stepOf(b.loaded.state, 'mine')).toBe(4);
    expect(stepOf(hostState(host), 'mine')).toBe(4);
  });

  it('does not let a mirror written by a session that never read the Even app copy hide that copy', async () => {
    const local = fakeWebViewStorage();
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    local.clear(); // the WebView storage did not survive the restart

    // Second session: the Even app cannot be read at all, the user works on the built-ins.
    host.onGet = 'reject';
    const b = await boot(bridge);
    b.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 3));
    await run(60_000);
    expect(local.get(KEYS.library)).toBeDefined(); // newer than the Even app copy, but not a version of it

    // Third session: the Even app answers again.
    host.onGet = 'ok';
    const c = await boot(bridge);
    expect(ids(c.loaded.state)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(c.loaded.state, 'mine')).toBe(2);
    c.storage.save(atStep(c.loaded.state!, 'mine', 3));
    await run(1000);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
  });

  describe('a library saved by an earlier version, and a first start that could not read it', () => {
    const legacy = JSON.stringify({
      version: 1,
      protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min\n2. Mix', updatedAt: 1 }],
      runs: { 'x-1': { protocolId: 'x-1', stepIndex: 1 } },
    });

    /** Every start gets its own bridge to the same Even app, and its own call queue, so an earlier page is really gone. */
    async function pages() {
      const local = fakeWebViewStorage();
      const data = new Map([[KEYS.legacy, legacy]]);
      let current: ReturnType<typeof fakeHost> | undefined;
      const open = async () => {
        if (current) current.host.onGet = current.host.onSet = 'reject'; // the closed page reaches nothing any more
        vi.resetModules();
        ({ createStorage } = await import('../src/storage'));
        current = fakeHost();
        current.host.data = data;
        return current;
      };
      return { local, data, open };
    }

    const saved = (data: Map<string, string>): AppState | undefined =>
      decode({ library: data.get(KEYS.library), session: data.get(KEYS.session), legacy: data.get(KEYS.legacy) });

    it('a mirror written before the Even app could be read does not hide a library saved by an earlier version', async () => {
      const { local, data, open } = await pages();

      // Start 1: the reads are rejected, the user taps once on a built-in. The late check finds
      // the old library and writes nothing. Then the page is closed, with no foreground event.
      const first = await open();
      first.host.failGets = 5; // the reads at start, and the two re-reads that follow by themselves
      const a = await boot(first.bridge);
      expect(a.loaded.state).toBeUndefined();
      a.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
      await run(1000);
      expect(first.host.sets).toEqual([]);
      // The mirror holds the user's library by now, not the built-ins the page started on.
      expect(ids(decode({ library: local.get(KEYS.library), session: local.get(KEYS.session) }))).toEqual(['x-1']);

      // Start 2: every read works.
      const second = await open();
      const b = await boot(second.bridge);
      // Before the fix: the built-ins from the mirror, and no word of a problem.
      expect(b.loaded.problem).toBeUndefined();
      expect(ids(b.loaded.state)).toEqual(['x-1']);
      expect(stepOf(b.loaded.state, 'x-1')).toBe(1);
      b.storage.save(atStep(b.loaded.state!, 'x-1', 2));
      await run(1000);
      expect(ids(saved(data))).toEqual(['x-1']); // before the fix the new keys got the built-ins here
      expect(data.get(KEYS.legacy)).toBe(legacy);

      // Start 3, the mirror gone.
      local.clear();
      const third = await open();
      const c = await boot(third.bridge);
      expect(ids(c.loaded.state)).toEqual(['x-1']);
      expect(stepOf(c.loaded.state, 'x-1')).toBe(2);
    });

    it('nor when the reads failed for the whole of that first start', async () => {
      const { local, data, open } = await pages();
      const first = await open();
      first.host.onGet = 'reject';
      const a = await boot(first.bridge);
      a.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
      await run(60_000);
      expect(first.host.sets).toEqual([]);
      expect(ids(decode({ library: local.get(KEYS.library), session: local.get(KEYS.session) }))).toEqual(['builtin-a']);

      const second = await open();
      const b = await boot(second.bridge);
      expect(ids(b.loaded.state)).toEqual(['x-1']);
      expect(stepOf(b.loaded.state, 'x-1')).toBe(1);
      b.storage.save(atStep(b.loaded.state!, 'x-1', 2));
      await run(1000);
      expect(ids(saved(data))).toEqual(['x-1']);
    });

    it('nor when a second start could not read it either and went on from that mirror', async () => {
      const { data, open } = await pages();
      const first = await open();
      first.host.onGet = 'reject';
      const a = await boot(first.bridge);
      a.storage.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1));
      await run(60_000);

      // Start 2 has only the mirror to show. Then the Even app answers, and the user taps.
      const second = await open();
      second.host.failGets = 5; // the reads at start, and the two re-reads that follow by themselves
      const b = await boot(second.bridge, { onNewer: true });
      expect(ids(b.loaded.state)).toEqual(['builtin-a']);
      expect(b.loaded.problem).toMatch(/could not be read/);
      b.storage.save(atStep(b.loaded.state!, 'builtin-a', 2));
      await run(1000);
      // The mirror it started from was never a version of saved data, so the old key is looked at.
      expect(second.host.sets).toEqual([]);
      expect(ids(b.newer[b.newer.length - 1])).toEqual(['x-1']);
      expect(saved(data)?.protocols.map((p) => p.id)).toEqual(['x-1']);
    });

    it('still prefers the mirror once the Even app has been read and found empty', async () => {
      const { local, data, open } = await pages();
      data.clear(); // a true first start: nothing saved anywhere
      const first = await open();
      const a = await boot(first.bridge);
      let state = atStep(makeState([protocol('builtin-a')]), 'builtin-a', 1);
      a.storage.save(state);
      await run(1000);
      expect(stepOf(saved(data), 'builtin-a')).toBe(1);
      // The last tap before the page is closed reaches the mirror alone.
      first.host.onSet = 'hang';
      state = atStep(state, 'builtin-a', 2);
      a.storage.save(state);
      await run(1000);
      expect(local.get(KEYS.session)).not.toContain('"unread"');
      expect(local.get(KEYS.library)).not.toContain('"unread"');

      const second = await open();
      const b = await boot(second.bridge);
      expect(stepOf(b.loaded.state, 'builtin-a')).toBe(2);
    });
  });

  it('falls back to the mirror when the Even app cannot be read, and reports it', async () => {
    fakeWebViewStorage();
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.onGet = 'reject';
    const b = await boot(bridge);
    expect(b.loaded.problem).toMatch(/could not be read/);
    expect(ids(b.loaded.state)).toEqual(['mine', 'builtin-a']);
    expect(stepOf(b.loaded.state, 'mine')).toBe(2);

    // The Even app answers again: the mirror was a version of its copy, so the change is simply stored.
    host.onGet = 'ok';
    b.storage.save(atStep(b.loaded.state!, 'mine', 3));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(3);
  });

  it('works on the mirror alone outside the Even app', async () => {
    const local = fakeWebViewStorage();
    const a = await boot(undefined);
    expect(a.loaded).toEqual({});
    a.storage.save(atStep(makeState([protocol('mine')]), 'mine', 2));
    await run(1000);
    expect(local.has(KEYS.library)).toBe(true);
    const b = await boot(undefined);
    expect(stepOf(b.loaded.state, 'mine')).toBe(2);
    expect(await b.storage.reload()).toBeUndefined();
  });
});

describe('storage: another copy of the page was running', () => {
  /** Foreground page at step 1, then a background copy that advances to step 7 while the phone is locked. */
  async function lockedPhone() {
    const { host, bridge } = fakeHost();
    const foreground = await boot(bridge);
    const start = atStep(makeState([protocol('mine')]), 'mine', 1);
    foreground.storage.save(start);
    foreground.storage.flush(); // phone locks
    await run(1000);

    vi.resetModules();
    const other: StorageModule = await import('../src/storage');
    const background = other.createStorage(bridge as never);
    const loading = background.load();
    await run(100);
    let state = (await loading).state!;
    for (let step = 2; step <= 7; step++) {
      state = atStep(state, 'mine', step);
      background.save(state);
      await run(60_000);
    }
    return { host, bridge, foreground, start };
  }

  it('reload() returns what the other copy saved, once', async () => {
    const { host, foreground } = await lockedPhone();
    expect(stepOf(hostState(host), 'mine')).toBe(7);

    const reloading = foreground.storage.reload();
    await run(100);
    const newer = await reloading;
    expect(stepOf(newer, 'mine')).toBe(7);
    expect(ids(newer)).toEqual(['mine']);

    const again = foreground.storage.reload();
    await run(100);
    expect(await again).toBeUndefined();

    // Carrying on from the adopted state saves normally.
    foreground.storage.save(atStep(newer!, 'mine', 8));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(8);
  });

  it('reload() returns nothing when only this page has written', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    const state = atStep(makeState([protocol('mine')]), 'mine', 1);
    a.storage.save(state);
    await run(1000);
    const first = a.storage.reload();
    await run(100);
    expect(await first).toBeUndefined();

    // Also with a change of its own still on the way to the Even app.
    host.onSet = 'false';
    a.storage.save(atStep(state, 'mine', 2));
    await run(1000);
    const second = a.storage.reload();
    await run(100);
    expect(await second).toBeUndefined();

    // And straight after loading, before anything was saved.
    const b = await boot(bridge);
    const third = b.storage.reload();
    await run(100);
    expect(await third).toBeUndefined();
  });

  it('reload() returns nothing, and loses nothing, when the Even app does not answer', async () => {
    const { host, foreground, start } = await lockedPhone();
    host.onGet = 'reject';
    const reloading = foreground.storage.reload();
    await run(100);
    expect(await reloading).toBeUndefined();
    host.onGet = 'ok';
    const retry = foreground.storage.reload();
    await run(100);
    expect(stepOf(await retry, 'mine')).toBe(7);
    expect(stepOf(start, 'mine')).toBe(1);
  });

  it('a change saved while reload() is still reading does not overwrite what the other copy saved', async () => {
    const { host, foreground, start } = await lockedPhone();
    // The phone unlocks: the page asks for the saved state, and in the same moment a timer
    // of its own (old) state ends, which is saved and flushed at once.
    const reloading = foreground.storage.reload();
    foreground.storage.save({ ...start, values: { mine: ['stale'] } } as AppState);
    foreground.storage.flush();
    await run(100);
    const newer = await reloading;
    expect(stepOf(newer, 'mine')).toBe(7);
    expect(stepOf(hostState(host), 'mine')).toBe(7); // before the fix: back at step 1
    expect(hostState(host)!.values).toEqual({});
  });

  it('keeps a protocol edited here when only the progress changed elsewhere', async () => {
    const { host, foreground, start } = await lockedPhone();
    // Edited on the phone page just before the reload, not yet stored.
    foreground.storage.save({ ...start, protocols: [...start.protocols, protocol('just-added')] });
    const reloading = foreground.storage.reload();
    await run(100);
    const newer = await reloading;
    expect(stepOf(newer, 'mine')).toBe(7);
    expect(ids(newer)).toEqual(['mine', 'just-added']);
    foreground.storage.save(newer!);
    await run(1000);
    expect(ids(hostState(host))).toEqual(['mine', 'just-added']);
    expect(stepOf(hostState(host), 'mine')).toBe(7);
  });

  it('never stamps a write older than the newest value it has read, even when the clock went back', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    const readStamp = JSON.parse(host.data.get(KEYS.session)!).savedAt as number;
    expect(readStamp).toBeGreaterThanOrEqual(T0);

    vi.setSystemTime(T0 - 3_600_000); // the phone's clock was corrected by an hour
    const b = await boot(bridge);
    b.storage.save(atStep(b.loaded.state!, 'mine', 3));
    await run(1000);
    expect(JSON.parse(host.data.get(KEYS.session)!).savedAt).toBeGreaterThan(readStamp);
    const c = await boot(bridge);
    expect(stepOf(c.loaded.state, 'mine')).toBe(3);
  });
});

describe('wiring-2: a copy of the page that comes back with older state', () => {
  /** Two running copies of the page on one Even app: A (at step 2) and B, which loads the same and goes on to step 6. */
  async function twoCopies(options: { bSaves?: boolean } = {}) {
    const { host, bridge } = fakeHost();
    await savedSession(bridge); // 'mine' at step 2
    const newerA: [AppState, string][] = [];
    const a = createStorage(bridge as never, () => undefined, (state, why) => newerA.push([state, why]));
    const loadingA = a.load();
    await run(100);
    const stateA = (await loadingA).state!;

    vi.resetModules();
    const other: StorageModule = await import('../src/storage');
    const b = other.createStorage(bridge as never);
    const loadingB = b.load();
    await run(100);
    let stateB = (await loadingB).state!;
    if (options.bSaves !== false) {
      for (let step = 3; step <= 6; step++) {
        stateB = atStep(stateB, 'mine', step);
        b.save(stateB);
        await run(1000);
      }
    }
    return { host, a, b, stateA, stateB, newerA };
  }

  it('takes over what the other copy saved instead of writing its own older state over it', async () => {
    const { host, a, stateA, newerA } = await twoCopies();
    expect(stepOf(hostState(host), 'mine')).toBe(6);

    // A wakes up; its half-second tick ends a timer on its old state and saves at once.
    host.sets.length = 0;
    a.save({ ...atStep(stateA, 'mine', 2), timerEnded: true } as unknown as AppState);
    a.flush();
    await run(1000);

    // Before the fix: the Even app held A's step 2 again, and steps 3 to 6 were gone.
    expect(stepOf(hostState(host), 'mine')).toBe(6);
    expect(host.sets).toEqual([]);
    expect(newerA).toHaveLength(1);
    expect(stepOf(newerA[0][0], 'mine')).toBe(6);
    expect(newerA[0][1]).toBe('other');

    // From the state it took over, A saves normally.
    a.save(atStep(newerA[0][0], 'mine', 7));
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(7);
  });

  it('does the same when both copies stamp their change with the same millisecond', async () => {
    const local = fakeWebViewStorage();
    const { host, a, b, stateA, stateB, newerA } = await twoCopies({ bSaves: false });
    // Both see the timer end on the same tick. B's write lands first; A's follows within the same millisecond.
    b.save(atStep(stateB, 'mine', 6));
    b.flush();
    await run(0);
    expect(stepOf(hostState(host), 'mine')).toBe(6);
    const stampB = JSON.parse(host.data.get(KEYS.session)!).savedAt as number;
    host.sets.length = 0;
    a.save(atStep(stateA, 'mine', 3));
    a.flush();
    // What A is about to write is in the mirror already: it carries the very stamp B used.
    expect(JSON.parse(local.get(KEYS.session)!).savedAt).toBe(stampB);
    await run(0);
    // An equal stamp used to count as "not newer", whoever wrote it: A would have kept its own state.
    expect(stepOf(hostState(host), 'mine')).toBe(6);
    expect(host.sets).toEqual([]);
    expect(newerA.map(([state, why]) => [stepOf(state, 'mine'), why])).toEqual([[6, 'other']]);
  });

  it('a copy on its own writes as before, one read ahead of each write', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge, { onNewer: true });
    let state = atStep(makeState([protocol('mine')]), 'mine', 0);
    a.storage.save(state);
    await run(1000);
    host.gets.length = 0;
    host.sets.length = 0;
    for (let step = 1; step <= 3; step++) {
      state = atStep(state, 'mine', step);
      a.storage.save(state);
      await run(1000);
    }
    expect(host.sets).toEqual([KEYS.session, KEYS.session, KEYS.session]);
    expect(host.gets).toEqual([KEYS.session, KEYS.session, KEYS.session]);
    expect(stepOf(hostState(host), 'mine')).toBe(3);
    expect(a.newer).toEqual([]); // its own writes are never mistaken for another copy's
  });

  it('does not write while the value cannot be read first, and writes once it can', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = atStep(makeState([protocol('mine')]), 'mine', 0);
    a.storage.save(state);
    await run(1000);
    host.onGet = 'reject';
    host.sets.length = 0;
    state = atStep(state, 'mine', 1);
    a.storage.save(state);
    await run(5000);
    expect(host.sets).toEqual([]);
    host.onGet = 'ok';
    await run(10_000);
    expect(stepOf(hostState(host), 'mine')).toBe(1);
  });

  it('reload(true) costs one read while nothing changed, and fetches the library too once the session did', async () => {
    const { host, a, b, stateB, newerA } = await twoCopies({ bSaves: false });
    host.gets.length = 0;
    const idle = a.reload(true);
    await run(100);
    expect(await idle).toBeUndefined();
    expect(host.gets).toEqual([KEYS.session]);

    b.save(atStep(stateB, 'mine', 5));
    await run(1000);
    host.gets.length = 0;
    const found = a.reload(true);
    await run(100);
    expect(stepOf(await found, 'mine')).toBe(5);
    expect(host.gets.filter((key) => key === KEYS.library)).toHaveLength(1);
    expect(newerA).toEqual([]); // handed out by reload() itself, as another copy's state
  });
});

describe('wiring-5: saved data that could not be read at start is asked for again without a touch', () => {
  it('reads it 2 s later and hands it over as found late', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 3; // "host not ready" for the three tries at start
    const newer: [AppState, string][] = [];
    const storage = createStorage(bridge as never, () => undefined, (state, why) => newer.push([state, why]));
    const loading = storage.load();
    await run(1500);
    const loaded = await loading;
    expect(loaded.state).toBeUndefined();
    expect(loaded.problem).toMatch(/could not be read/);
    expect(newer).toEqual([]);

    // Nobody touches anything. Before the fix: no further read, ever.
    await run(2000);
    const last = newer[newer.length - 1];
    expect(ids(last[0])).toEqual(['mine', 'builtin-a']);
    expect(stepOf(last[0], 'mine')).toBe(2);
    expect(newer.every(([, why]) => why === 'late')).toBe(true);
    expect(host.sets.filter((key) => !key.endsWith('.bak'))).toHaveLength(2); // only the first session's own writes
  });

  it('keeps asking: after 2, 4 and 8 s, then every 15 s', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.onGet = 'reject';
    const newer: AppState[] = [];
    const storage = createStorage(bridge as never, () => undefined, (state) => newer.push(state));
    const loading = storage.load();
    await run(1000);
    await loading;
    const t0 = Date.now();
    host.gets.length = 0;
    const at: number[] = [];
    const get = bridge.getLocalStorage;
    bridge.getLocalStorage = (key: string) => {
      at.push(Date.now() - t0);
      return get(key);
    };
    await run(60_000);
    expect(at).toHaveLength(6);
    expect(at[0]).toBeGreaterThan(1500);
    expect(at[0]).toBeLessThanOrEqual(2000);
    expect(at.slice(1).map((t, i) => t - at[i])).toEqual([4000, 8000, 15_000, 15_000, 15_000]);
    expect(newer).toEqual([]);

    host.onGet = 'ok';
    await run(15_000);
    expect(stepOf(newer[newer.length - 1], 'mine')).toBe(2);
    const reads = at.length;
    await run(5 * 60_000);
    expect(at.length).toBe(reads); // found: the asking stops
  });

  it('covers a library saved by an earlier version under the old key', async () => {
    const { host, bridge } = fakeHost();
    host.data.set(KEYS.legacy, JSON.stringify({
      version: 1,
      protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min\n2. Mix', updatedAt: 1 }],
      runs: { 'x-1': { protocolId: 'x-1', stepIndex: 1 } },
    }));
    host.failGets = 3;
    const b = await boot(bridge, { onNewer: true });
    expect(b.loaded.state).toBeUndefined();
    const adopted = b.newer[b.newer.length - 1];
    expect(ids(adopted)).toEqual(['x-1']);
    expect(stepOf(adopted, 'x-1')).toBe(1);
  });

  it('an empty answer to such a re-read settles nothing: the value is read again before the first write', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    // Rejected at start; then the Even app answers '' for a while (a read that failed inside it), then properly.
    host.failGets = 3;
    const b = await boot(bridge, { onNewer: true });
    expect(b.newer.length).toBeGreaterThan(0); // found by the re-read
    // Same again with the empty answers in between.
    vi.resetModules();
    ({ createStorage } = await import('../src/storage'));
    host.failGets = 3;
    const c = createStorage(bridge as never, () => undefined, () => undefined);
    const loading = c.load();
    await run(1500);
    await loading;
    host.failGets = 4;
    host.onGetFail = 'empty';
    await run(2000); // the re-read gets '' for every key
    expect(host.failGets).toBeLessThan(4);
    host.failGets = 0;
    host.sets.length = 0;
    c.save(atStep(makeState([protocol('builtin-a')]), 'builtin-a', 0));
    await run(1000);
    // Had the empty answers counted as "nothing saved", this write would have replaced the user's library.
    expect(host.sets).toEqual([]);
    expect(ids(hostState(host))).toEqual(['mine', 'builtin-a']);
  });
});

describe('wiring-12: the Even app copy catches up by itself once writes work again', () => {
  it('stores the pending change within 20 s of the Even app taking writes again, with nothing touched', async () => {
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = atStep(makeState([protocol('mine')]), 'mine', 0);
    a.storage.save(state);
    await run(1000);
    host.onSet = 'false';
    for (let step = 1; step <= 2; step++) {
      state = atStep(state, 'mine', step);
      a.storage.save(state);
      await run(30_000);
    }
    expect(stepOf(hostState(host), 'mine')).toBe(0);

    host.onSet = 'ok';
    await run(20_000);
    // Before the fix: still step 0 two minutes later, until the next change.
    expect(stepOf(hostState(host), 'mine')).toBe(2);
    host.sets.length = 0;
    await run(5 * 60_000);
    expect(host.sets).toEqual([]); // stored: the retries stop
  });

  it('after a page reload from the newer mirror, brings the Even app copy up to date without a change', async () => {
    fakeWebViewStorage();
    const { host, bridge } = fakeHost();
    const a = await boot(bridge);
    let state = atStep(makeState([protocol('mine')]), 'mine', 0);
    a.storage.save(state);
    await run(1000);
    host.onSet = 'false'; // refused from here on: only the mirror gets the next steps
    state = atStep(state, 'mine', 3);
    a.storage.save(state);
    await run(1000);
    expect(stepOf(hostState(host), 'mine')).toBe(0);

    // The page is reloaded: the old one reaches nothing any more, the new one finds the Even app taking writes again.
    host.onSet = host.onGet = 'reject';
    vi.resetModules();
    ({ createStorage } = await import('../src/storage'));
    const next = fakeHost();
    next.host.data = host.data;
    const b = await boot(next.bridge);
    expect(stepOf(b.loaded.state, 'mine')).toBe(3);
    // Nothing is changed on the new page. Before the fix the Even app stayed on step 0 until something was.
    expect(stepOf(hostState(host), 'mine')).toBe(3);
    expect(next.host.sets).toEqual([KEYS.session]);
  });
});

describe('wiring-4: saved data found by a later look is handed over as found late, not as another copy’s state', () => {
  it('reload() gives it to onNewer with the reason, and does not return it as something to switch to', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 5; // the reads at start, and the two re-reads that follow by themselves
    const newer: [AppState, string][] = [];
    const storage = createStorage(bridge as never, () => undefined, (state, why) => newer.push([state, why]));
    const loading = storage.load();
    await run(7000);
    expect((await loading).state).toBeUndefined();
    expect(newer).toEqual([]);

    // The page comes to the foreground: main.ts looks for another copy's changes.
    const reloading = storage.reload();
    await run(100);
    // Before the fix reload() returned the saved state and main.ts replaced everything with it.
    expect(await reloading).toBeUndefined();
    expect(newer.map(([, why]) => why)).toEqual(['late', 'late']); // library, then session
    expect(ids(newer[1][0])).toEqual(['mine', 'builtin-a']);
    expect(stepOf(newer[1][0], 'mine')).toBe(2);
  });
});

describe('wiring-5: the regular look for another copy, on a page whose first read failed', () => {
  it('does not take the saved session ahead of the library it belongs to', async () => {
    const { host, bridge } = fakeHost();
    await savedSession(bridge);
    host.failGets = 3;
    const newer: [AppState, string][] = [];
    const storage = createStorage(bridge as never, () => undefined, (state, why) => newer.push([state, why]));
    const loading = storage.load();
    await run(1000);
    expect((await loading).state).toBeUndefined();

    // main.ts looks every few seconds; this look comes before storage's own re-read.
    const looking = storage.reload(true);
    await run(100);
    expect(await looking).toBeUndefined();
    // Session first would hand out the run of 'mine' next to the built-in library: normalize() drops such a run.
    expect(newer.map(([state, why]) => [ids(state), stepOf(state, 'mine'), why])).toEqual([
      [['mine', 'builtin-a'], undefined, 'late'],
      [['mine', 'builtin-a'], 2, 'late'],
    ]);
  });
});

describe('wiring-3: telling another copy’s write to the mirror from this page’s own value', () => {
  it('writtenByOther() is true for a value sealed by another copy, false for this page’s own and for anything else', async () => {
    const local = fakeWebViewStorage();
    const { bridge } = fakeHost();
    const a = await boot(bridge);
    a.storage.save(atStep(makeState([protocol('mine')]), 'mine', 1));
    await run(1000);
    const own = local.get(KEYS.session)!;
    expect(a.storage.writtenByOther(own)).toBe(false); // put back by a copy that took it over

    vi.resetModules();
    const other: StorageModule = await import('../src/storage');
    const b = other.createStorage(bridge as never);
    const loading = b.load();
    await run(100);
    b.save(atStep((await loading).state!, 'mine', 2));
    await run(1000);
    expect(a.storage.writtenByOther(local.get(KEYS.session)!)).toBe(true);
    expect(b.writtenByOther(local.get(KEYS.session)!)).toBe(false);

    expect(a.storage.writtenByOther(null)).toBe(false);
    expect(a.storage.writtenByOther('not json')).toBe(false);
    expect(a.storage.writtenByOther(encode(makeState([protocol('mine')])).session)).toBe(false); // no writer on it
  });
});

describe('two live copies: the heartbeat of the copy that drives the glasses', () => {
  const OWNER = 'lab-protocols/v2/owner';

  it('beat() leaves a small mark under its own key, and nothing else is written or read for it', async () => {
    const { host, bridge } = fakeHost();
    fakeWebViewStorage();
    await savedSession(bridge);
    const a = await boot(bridge);
    host.sets.length = 0;
    host.gets.length = 0;
    await run(5000);
    a.storage.beat();
    await run(100);
    expect(KEYS.owner).toBe(OWNER);
    expect(host.sets).toEqual([OWNER]);
    expect(host.gets).toEqual([]);
    expect(host.data.get(OWNER)!.length).toBeLessThan(60);
    expect(JSON.parse(host.data.get(OWNER)!)).toMatchObject({ at: Date.now() - 100 });
    // The saved state is untouched by it.
    expect(stepOf(hostState(host), 'mine')).toBe(2);
  });

  it('otherBeat() gives the age of another copy’s mark; none for this copy’s own, for no mark, and for one that cannot be read', async () => {
    const { host, bridge } = fakeHost();
    fakeWebViewStorage();
    await savedSession(bridge);
    const a = await boot(bridge);
    const b = await boot(bridge);
    const ask = async (who: typeof a): Promise<number | undefined> => {
      const asked = who.storage.otherBeat();
      await run(100);
      return asked;
    };
    expect(await ask(a)).toBeUndefined(); // nobody has left one
    b.storage.beat();
    await run(100);
    host.gets.length = 0;
    expect(await ask(a)).toBe(100);
    expect(host.gets).toEqual([OWNER]); // one small read
    expect(await ask(b)).toBeUndefined(); // its own
    await run(40_000);
    expect(await ask(a)).toBeGreaterThan(40_000); // gone stale: the caller decides what that means
    host.data.set(OWNER, 'not json');
    expect(await ask(a)).toBeUndefined();
    host.onGet = 'reject';
    expect(await ask(a)).toBeUndefined();
  });

  it('does not pile up when the Even app does not answer: one mark out at a time, no retry, no word to the user', async () => {
    const { host, bridge } = fakeHost();
    fakeWebViewStorage();
    await savedSession(bridge);
    const a = await boot(bridge);
    host.sets.length = 0;
    host.onSet = 'hang';
    for (let i = 0; i < 5; i++) {
      a.storage.beat();
      await run(1000);
    }
    expect(host.sets).toEqual([OWNER]);
    await run(60_000);
    expect(host.sets).toEqual([OWNER]);
    expect(a.problems).toEqual([]);
    // Once it answers again the next mark goes out with the time of that moment.
    host.onSet = 'ok';
    a.storage.beat();
    await run(31_000);
    expect(JSON.parse(host.data.get(OWNER)!).at).toBeGreaterThan(T0 + 60_000);
  });

  it('goes through the queue like every storage call: never on top of a save that is out', async () => {
    const { host, bridge } = fakeHost();
    fakeWebViewStorage();
    const state = await savedSession(bridge);
    const a = await boot(bridge);
    const order: string[] = [];
    const set = bridge.setLocalStorage;
    let out = 0;
    bridge.setLocalStorage = async (key: string, value: string) => {
      order.push(`${key.split('/').pop()}${out ? ' OVERLAP' : ''}`);
      out++;
      await new Promise((done) => setTimeout(done, 400));
      out--;
      return set(key, value);
    };
    a.storage.save(atStep(state, 'mine', 3));
    a.storage.flush();
    await run(50);
    a.storage.beat();
    await run(2000);
    expect(order).toEqual(['session', 'owner']);
    expect(stepOf(hostState(host), 'mine')).toBe(3);
  });
});
