import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { protocolFromSource } from './core/parse';
import type { AppState, Protocol } from './core/types';
import { builtinProtocols, FIRST_RELEASE_BUILTINS } from './data/builtins';
import { bridgeCall, BridgeTimeout, CALL_TIMEOUT_MS } from './glasses/queue';

/**
 * State is kept in two values so the write after every tap stays small:
 * - library: the protocol texts and the list of built-ins already handed out. Tens of
 *   kilobytes, written only when a protocol is added, edited or deleted.
 * - session: everything else in AppState (runs, values, screen, ...), written per change.
 * `legacy` is the single value earlier versions wrote. It is still read, so their
 * libraries carry over, and it is never written or removed.
 */
export const STORAGE_KEYS = {
  library: 'lab-protocols/v2/library',
  session: 'lab-protocols/v2/session',
  legacy: 'lab-protocols/v1',
  /** Not state: the heartbeat of the copy of the page that drives the glasses, see Storage.beat(). */
  owner: 'lab-protocols/v2/owner',
} as const;

type Part = 'library' | 'session';
/** Library first: a session refers to protocols by id, so it should never be stored ahead of them. */
const PARTS: readonly Part[] = ['library', 'session'];

const SAVE_DELAY_MS = 800;
const READ_TRIES = 3;
const READ_RETRY_MS = 300;
/** Pauses between the first attempts to store a change that was not taken. */
const WRITE_RETRY_MS = [2000, 4000, 8000];
/**
 * After those, attempts go on at this pace for as long as anything is unwritten: the user
 * was told that changes are "saved as soon as it answers", and may not touch the app again.
 */
const WRITE_RETRY_SLOW_MS = 20_000;
/** The same pattern for saved data that could not be read when the page started. */
const REREAD_MS = [2000, 4000, 8000];
const REREAD_SLOW_MS = 15_000;
/** Failed attempts in a row after which the user is told that nothing is being saved. */
const REPORT_AFTER_FAILURES = 3;

const READ_PROBLEM =
  'Saved protocols and progress could not be read from the Even app. What you see may be out of date until it answers.';
const DAMAGED_PROBLEM =
  'Saved data in the Even app is damaged and could not be read. It is kept as a backup copy before anything replaces it.';
const SAVE_PROBLEM =
  'Changes are not being saved to the Even app. They are kept on this page and saved as soon as it answers.';
const FOUND_LATE_PROBLEM =
  'Saved protocols and progress were found in the Even app after all. They replace what is shown here when you next return to the app; changes made until then may not be kept.';

type Json = Record<string, unknown>;
/** How a look at the Even app's value before a write ended. */
type Looked = 'clear' | 'failed' | 'adopted';

/** One stored value, opened. `data` is not checked beyond being an object: core/app normalize() fills the gaps. */
interface Blob {
  /** When it was written (ms). 0 for values written before stamps existed. */
  savedAt: number;
  /** Stamp of the newest copy in the Even app that the writer knew its data descended from. */
  base: number;
  /** Which running copy of the page wrote it. */
  writer?: string;
  /**
   * Only on a value in the WebView mirror: its writer had started the part from nothing and
   * had not yet been able to read the Even app's copy. Such a value is nobody's later
   * version, however new its stamp, so it never wins over a copy in the Even app.
   */
  unread?: boolean;
  data: Json;
}

/** Where the data this page holds for one part comes from, to tell an older copy of it from someone else's changes. */
interface Lineage {
  savedAt: number;
  base: number;
  kin: (string | undefined)[];
}

interface Library {
  protocols: Protocol[];
  builtins: string[];
}

export interface SavedBlobs {
  library?: string | null;
  session?: string | null;
  legacy?: string | null;
}

/**
 * Why saved data replaces what the page holds:
 * - 'late': it could not be read when the page started and is read only now. The page may
 *   have been used meanwhile, so the two have to be joined.
 * - 'other': another running copy of the page wrote it after this one last read or wrote.
 */
export type NewerReason = 'late' | 'other';

export interface LoadResult {
  state?: AppState;
  /** A sentence for the user when saved data could not be read. */
  problem?: string;
}

export interface Storage {
  load(): Promise<LoadResult>;
  /** Stores the state soon (changes in quick succession are written once). */
  save(state: AppState): void;
  /** Writes any pending change now (before the app is backgrounded or closed). */
  flush(): void;
  /**
   * Reads the Even app's copy again and returns it only when it holds changes this page
   * has not seen, i.e. another copy of the page was running (the Even app can run one in
   * the background while the phone is locked). Otherwise undefined.
   * `quick` reads the session alone and the library only when the session has such changes
   * (for a regular look that should cost one small read).
   * Saved data that was never read before is not returned here: it goes to `onNewer` as 'late'.
   */
  reload(quick?: boolean): Promise<AppState | undefined>;
  /**
   * True when `raw`, a stored session value, was written by another running copy of the
   * page. For the WebView's "storage" event, which tells of another page's write to the
   * mirror at once, but is also raised when the other copy merely puts this page's own
   * value back there (on taking it over).
   */
  writtenByOther(raw: string | null): boolean;
  /**
   * Leaves this copy's heartbeat in the Even app's storage: who it is and when. The copy
   * that drives the glasses calls it every few seconds while something is going on, so that
   * another copy can tell "waiting for a timer" from "gone". About 40 bytes under their own
   * key, through the same queue as every storage call. One at a time; never retried, never
   * reported: the next one comes soon enough.
   */
  beat(): void;
  /**
   * Reads the heartbeat (one small read). The age in ms of one left by another copy of the
   * page; undefined when there is none, when it is this copy's own, or when it cannot be read.
   */
  otherBeat(): Promise<number | undefined>;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const stampOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function parseBlob(part: Part, raw: string | null | undefined): Blob | undefined {
  if (!raw) return undefined;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!isObject(saved) || saved.version !== 2) return undefined;
    const data = saved[part];
    if (!isObject(data)) return undefined;
    if (part === 'library' && !Array.isArray(data.protocols)) return undefined;
    return {
      savedAt: stampOf(saved.savedAt),
      base: stampOf(saved.base),
      writer: typeof saved.writer === 'string' ? saved.writer : undefined,
      unread: saved.unread === true,
      data,
    };
  } catch {
    return undefined;
  }
}

/** The single value written by earlier versions, split the way it is stored now. It carries no stamp, so anything stamped is newer. */
function parseLegacy(raw: string | null | undefined): Record<Part, Blob> | undefined {
  if (!raw) return undefined;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!isObject(saved) || saved.version !== 1 || !Array.isArray(saved.protocols)) return undefined;
    const session: Json = { ...saved };
    delete session.version;
    delete session.protocols;
    delete session.builtins;
    return {
      // Libraries saved by the first release have no list of built-ins: they were given exactly its set.
      library: { savedAt: 0, base: 0, data: { protocols: saved.protocols, builtins: saved.builtins ?? FIRST_RELEASE_BUILTINS } },
      session: { savedAt: 0, base: 0, data: session },
    };
  } catch {
    return undefined;
  }
}

function resolve(saved: SavedBlobs): Partial<Record<Part, Blob>> {
  const out: Partial<Record<Part, Blob>> = {};
  for (const part of PARTS) out[part] = parseBlob(part, saved[part]);
  if (!out.library || !out.session) {
    const legacy = parseLegacy(saved.legacy);
    for (const part of PARTS) out[part] ??= legacy?.[part];
  }
  return out;
}

function libraryFrom(data: Json): Library {
  const stored = Array.isArray(data.protocols) ? (data.protocols as Partial<Protocol>[]) : [];
  return {
    // The text is the source of truth: re-reading it picks up anything a newer app version understands.
    protocols: stored
      .filter((p): p is Partial<Protocol> & Pick<Protocol, 'id' | 'source'> => !!p && typeof p.source === 'string' && typeof p.id === 'string')
      .map((p) => protocolFromSource(p.source, p.updatedAt ?? 0, p)),
    builtins: Array.isArray(data.builtins) ? (data.builtins as string[]) : FIRST_RELEASE_BUILTINS,
  };
}

/** Used when a session survived but its library did not: the same library a first start gets. */
function builtinLibrary(): Library {
  const protocols = builtinProtocols(Date.now());
  return { protocols, builtins: protocols.flatMap((p) => (p.builtin ? [p.builtin] : [])) };
}

function sessionOf(state: AppState): Json {
  // Everything except the library, whatever fields the state has now or gains later.
  const session: Json = { ...state };
  delete session.protocols;
  delete session.builtins;
  return session;
}

function assemble(library: Library, session: Json): AppState {
  return { ...session, protocols: library.protocols, builtins: library.builtins } as unknown as AppState;
}

function stateFrom(blobs: Partial<Record<Part, Blob>>): AppState | undefined {
  if (!blobs.library && !blobs.session) return undefined;
  return assemble(blobs.library ? libraryFrom(blobs.library.data) : builtinLibrary(), blobs.session?.data ?? {});
}

function libraryBody(state: AppState): string {
  // Steps are rebuilt from the text on load, so only the text is stored.
  const protocols = state.protocols.map(({ id, source, updatedAt, builtin }) =>
    builtin ? { id, source, updatedAt, builtin } : { id, source, updatedAt },
  );
  return JSON.stringify({ protocols, builtins: state.builtins });
}

const sessionBody = (state: AppState): string => JSON.stringify(sessionOf(state));

function seal(part: Part, body: string, savedAt: number, base: number, writer: string, unread = false): string {
  const mark = unread ? '"unread":true,' : '';
  return `{"version":2,"savedAt":${savedAt},"base":${base},"writer":${JSON.stringify(writer)},${mark}"${part}":${body}}`;
}

/**
 * True when `theirs` has to replace what `ours` describes: it is newer, or it is older
 * but holds changes ours does not descend from (written by another copy of the page
 * after the last copy this one knew about).
 */
function replaces(theirs: Blob, ours: Lineage): boolean {
  if (theirs.savedAt > ours.savedAt) return true;
  // An equal stamp is no proof of being the same value: two copies that never read each
  // other can issue the same one. So it goes through the test of descent like an older one.
  return theirs.savedAt > ours.base && !(theirs.writer !== undefined && ours.kin.includes(theirs.writer));
}

/** Reads saved state: the two current values, or the single value of earlier versions (also accepted as a plain string). */
export function decode(saved: string | null | undefined | SavedBlobs): AppState | undefined {
  if (saved === null || saved === undefined) return undefined;
  return stateFrom(resolve(typeof saved === 'string' ? { legacy: saved } : saved));
}

export function encode(state: AppState, savedAt = Date.now()): { library: string; session: string } {
  return {
    library: seal('library', libraryBody(state), savedAt, 0, ''),
    session: seal('session', sessionBody(state), savedAt, 0, ''),
  };
}

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    // Storage unavailable or full: the Even app's copy (if any) still holds the data.
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Keeps state in the Even app's per-app storage when running inside it (the WebView's
 * own localStorage does not reliably survive there), mirrored to localStorage.
 * Writes are debounced, and go through the same queue as display updates because the
 * glasses link does not tolerate concurrent calls.
 *
 * Every stored value is stamped with the time it was written, so the newer of the two
 * copies wins on load and a copy written by another running page can be recognised.
 * A value in the Even app is never overwritten before it has been read: if reading
 * failed at start, storage keeps trying by itself, and it is read again just before the
 * first write. Until then what the page puts in the mirror is marked as unread, so that it
 * cannot pass for a later version of saved data at the next start either.
 *
 * Every write is preceded by a read of the same value. Another copy of the page can be
 * running (the Even app keeps one going while the phone is locked), and a copy that comes
 * back with older state must not save it over the other's progress: when the stored value
 * does not descend from what this page last read or wrote, it is taken over instead.
 *
 * `onProblem` gets a sentence for the user when changes keep failing to be stored. It can
 * be called at any time, not only while loading.
 * `onNewer` (optional) gets the state to switch to when a read finds saved data this page
 * never loaded, and why (see NewerReason). Without it the saved data is still never
 * overwritten: storage keeps it in place of what the page saves for that part, says so
 * through `onProblem`, and hands the state out on the next reload().
 */
export function createStorage(
  bridge: EvenAppBridge | undefined,
  onProblem: (message: string) => void = () => {},
  onNewer?: (state: AppState, why: NewerReason) => void,
): Storage {
  const me = Math.random().toString(36).slice(2, 10);
  /** Newest stamp read or issued here. New stamps are always above it, so nothing older than what was read is ever written. */
  let high = 0;
  /** The newest state known: loaded, taken over from the Even app, or handed to save(). */
  let latest: AppState | undefined;
  let dirty = false;
  /**
   * Parts of `latest` that were taken over from the Even app late and that the app has not
   * been given yet (no onNewer). Until reload() hands them out, what the app saves for
   * them is based on data that is about to be replaced, so it is not taken.
   */
  const waiting = new Set<Part>();
  let toldWaiting = false;
  /**
   * Parts whose data on this page descends from nothing the Even app ever held: started
   * without any saved copy, or from a mirror value marked as unread. Older saved data found
   * late is then not an earlier version of it, and has to replace it.
   */
  const orphan: Record<Part, boolean> = { library: true, session: true };
  /** The single value of earlier versions, read again (once) before the first write of an orphan part. */
  let lateLegacy: Partial<Record<Part, Blob>> | undefined;
  /** Set while reload() is reading. Writes wait for it: what it finds may replace what is about to be written. */
  let reading: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryStep = 0;
  let rereadStep = 0;
  /** Attempts to store that failed since the last one that worked. */
  let failures = 0;
  let reported = false;
  let pumping = false;
  /** A heartbeat is on its way (see beat()). */
  let beating = false;

  const lineage: Record<Part, Lineage> = {
    library: { savedAt: 0, base: 0, kin: [me] },
    session: { savedAt: 0, base: 0, kin: [me] },
  };
  /** The Even app's value for the part has been read (or there is no Even app), so writing cannot destroy unseen data. */
  const verified: Record<Part, boolean> = { library: !bridge, session: !bridge };
  /** Contents each copy is known to hold, to skip writes that change nothing. */
  const remoteBody: Partial<Record<Part, string>> = {};
  const localBody: Partial<Record<Part, string>> = {};
  /** The mirror's value for the part carries the unread mark. */
  const localMarked: Partial<Record<Part, boolean>> = {};
  /** The newest value built for each part and not yet known to be stored in the Even app. */
  const built: Partial<Record<Part, { body: string; blob: string; savedAt: number }>> = {};
  let libraryCache: { protocols: Protocol[]; builtins: string[]; body: string } | undefined;

  const bodyOf = (part: Part, state: AppState): string => {
    if (part === 'session') return sessionBody(state);
    // The library is large and rarely changes: encode it again only when its arrays were replaced.
    if (libraryCache?.protocols !== state.protocols || libraryCache.builtins !== state.builtins) {
      libraryCache = { protocols: state.protocols, builtins: state.builtins, body: libraryBody(state) };
    }
    return libraryCache.body;
  };

  // Storage calls are queued as their own kind ('storage'): they end in the phone app, and
  // if they hang there, that must not hold back screen updates to the glasses.

  /** Reads one value from the Even app; undefined when it could not be read. */
  const read = async (key: string, tries: number): Promise<string | undefined> => {
    if (!bridge) return undefined;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        const value: unknown = await bridgeCall(() => bridge.getLocalStorage(key), CALL_TIMEOUT_MS, 'storage');
        return typeof value === 'string' ? value : '';
      } catch (error) {
        // A call that timed out is still pending in the Even app: asking again would only
        // queue behind it. The value is read again before the first write instead.
        if (error instanceof BridgeTimeout || attempt === tries) break;
        await sleep(READ_RETRY_MS * attempt);
      }
    }
    return undefined;
  };

  /** Stores one value in the Even app; false when it was refused or the call failed. */
  const store = async (key: string, value: string): Promise<boolean> => {
    if (!bridge) return false;
    try {
      // Only an explicit false counts as a refusal. What a successful write returns has not
      // been observed on hardware, and treating any other value as failure could retry forever.
      return (await bridgeCall(() => bridge.setLocalStorage(key, value), CALL_TIMEOUT_MS, 'storage')) !== false;
    } catch {
      return false;
    }
  };

  /**
   * Switches to saved data read from the Even app for the given parts, keeping this page's
   * own data for the others. `raw` is the stored value itself; it is absent for data from
   * the old single value, which is then stored under the current keys by the next save.
   */
  const adopt = (taken: Partial<Record<Part, { blob: Blob; raw?: string }>>): AppState => {
    for (const part of PARTS) {
      const found = taken[part];
      if (!found) continue;
      lineage[part] = { savedAt: found.blob.savedAt, base: found.blob.savedAt, kin: [me, found.blob.writer] };
      orphan[part] = false;
      // Whatever was waiting to be written for this part was based on data that has just been replaced.
      built[part] = undefined;
      const body = JSON.stringify(found.blob.data);
      if (found.raw !== undefined) remoteBody[part] = body;
      // The mirror follows at once, also for data from the old single value (sealed here, with
      // the old value's stamp). Otherwise it would keep what this page held before, and that
      // is what the next start gets when the Even app cannot be read.
      const mirror = found.raw ?? seal(part, body, found.blob.savedAt, found.blob.base, me);
      if (writeLocal(STORAGE_KEYS[part], mirror)) {
        localBody[part] = body;
        localMarked[part] = false;
      }
    }
    const library = taken.library ? libraryFrom(taken.library.blob.data) : latest ?? builtinLibrary();
    const session = taken.session ? taken.session.blob.data : latest ? sessionOf(latest) : {};
    latest = assemble(library, session);
    return latest;
  };

  /**
   * Takes in what the Even app holds for one part. Returns the value when it has to
   * replace this page's data, 'damaged' when it is there but cannot be read, and
   * nothing when this page's data is the same or a later version of it.
   */
  const inspect = (part: Part, raw: string): Blob | 'damaged' | undefined => {
    // An empty answer proves nothing: it is also what a read that failed inside the Even app
    // looks like, and the data may sit under the old key. `verified` stays as it was, so
    // only check(), which looks further, can clear the part for writing.
    if (!raw) return undefined;
    const blob = parseBlob(part, raw);
    if (!blob) {
      // Not to be overwritten before it has been copied aside.
      verified[part] = false;
      return 'damaged';
    }
    verified[part] = true;
    high = Math.max(high, blob.savedAt);
    if (replaces(blob, lineage[part])) return blob;
    if (blob.savedAt > lineage[part].base || remoteBody[part] === undefined) {
      remoteBody[part] = JSON.stringify(blob.data);
      lineage[part].base = Math.max(lineage[part].base, blob.savedAt);
    }
    return undefined;
  };

  /**
   * Reads the Even app's value for the part before it is written over, so that whatever
   * is there is taken over or backed up, not lost: saved data that was never read (reading
   * failed at start), or what another copy of the page has written since.
   *
   * `final` is the look right before a write. Only that one settles that there is nothing
   * to lose: an empty answer is also what a read that failed inside the Even app looks
   * like, so an earlier look (the re-reads after a failed start) takes over what it finds
   * and otherwise leaves the question open, to be asked again at the last moment.
   */
  const look = async (part: Part, final: boolean): Promise<Looked> => {
    const key = STORAGE_KEYS[part];
    // Never read before: what is found now is the saved data the page should have started from.
    const why: NewerReason = verified[part] ? 'other' : 'late';
    const raw = await read(key, 1);
    if (raw === undefined) return 'failed';
    let found: { blob: Blob; raw?: string } | undefined;
    const current = inspect(part, raw);
    if (current === 'damaged') {
      // The backup is made when something is about to replace the value, not before.
      if (!final) return 'clear';
      if (!(await store(`${key}.bak`, raw))) return 'failed';
      verified[part] = true;
      return 'clear';
    }
    if (current) {
      found = { blob: current, raw };
    } else if (!raw && orphan[part]) {
      // Nothing under the current key, and this page's data for the part descends from nothing
      // saved: a library saved by an earlier version may still sit under the old key, unread or
      // misread at start.
      let legacy = lateLegacy;
      if (!legacy) {
        const old = await read(STORAGE_KEYS.legacy, 1);
        if (old === undefined) return 'failed';
        legacy = parseLegacy(old) ?? {};
        if (final || old) lateLegacy = legacy;
      }
      const blob = legacy[part];
      if (blob) found = { blob };
    }
    // Set here and not for an empty answer in inspect(): only at this point has every place
    // been read where a write could destroy or hide saved data.
    if (final || found) verified[part] = true;
    if (!found) return 'clear';
    const state = adopt({ [part]: found });
    if (onNewer) {
      onNewer(state, why);
    } else {
      waiting.add(part);
      if (!toldWaiting) {
        toldWaiting = true;
        onProblem(FOUND_LATE_PROBLEM);
      }
    }
    return 'adopted';
  };

  /** One look per part at a time: two that overlap could both take over the same saved data, and hand it out twice. */
  const looking: Partial<Record<Part, { final: boolean; done: Promise<Looked> }>> = {};
  const check = (part: Part, final = true): Promise<Looked> => {
    const running = looking[part];
    // A look that is under way answers for this one too, unless this is the one before a write and that is not.
    if (running && (running.final || !final)) return running.done;
    const after = running ? running.done.then(() => undefined, () => undefined) : Promise.resolve();
    const mine = {
      final,
      done: after.then(() => look(part, final)).finally(() => {
        if (looking[part] === mine) looking[part] = undefined;
      }),
    };
    looking[part] = mine;
    return mine.done;
  };

  /** True while what this page holds for the part may not be put in the mirror as if it were a version of saved data. */
  const unchecked = (part: Part): boolean => !!bridge && orphan[part] && !verified[part];

  /** Once the Even app's copy has been read, the mirror may count as a later version of it again. */
  const unmark = (part: Part): void => {
    const job = built[part];
    if (!localMarked[part] || unchecked(part) || !job || job.body !== localBody[part]) return;
    if (writeLocal(STORAGE_KEYS[part], job.blob)) localMarked[part] = false;
  };

  const push = async (part: Part): Promise<'stored' | 'failed' | 'adopted'> => {
    // Before every write, not only the first: see the note on other copies above.
    const outcome = await check(part);
    if (outcome !== 'clear') return outcome;
    unmark(part);
    const job = built[part];
    // Replaced by saved data while the check was out: nothing of ours is left to write.
    if (!job) return 'adopted';
    if (!(await store(STORAGE_KEYS[part], job.blob))) return 'failed';
    remoteBody[part] = job.body;
    lineage[part].base = Math.max(lineage[part].base, job.savedAt);
    return 'stored';
  };

  const unwritten = (part: Part): boolean => built[part] !== undefined && built[part].body !== remoteBody[part];

  const retryLater = (): void => {
    // Counted apart from the retry step, which starts over with every new change: someone
    // tapping through steps during an outage would otherwise never get to the end of a run
    // of retries, and never be told. Say so once, not on every change.
    if (++failures >= REPORT_AFTER_FAILURES && !reported) {
      reported = true;
      onProblem(SAVE_PROBLEM);
    }
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    const wait = WRITE_RETRY_MS[retryStep] ?? WRITE_RETRY_SLOW_MS;
    retryStep = Math.min(retryStep + 1, WRITE_RETRY_MS.length);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void pump();
    }, wait);
  };

  /**
   * Saved data that could not be read at start is asked for again until it answers. Without
   * this it would be read only before the first write, i.e. when the wearer next touches
   * something: a saved run would not be shown, and its timer would end unannounced.
   */
  const rereadLater = (): void => {
    const wait = REREAD_MS[rereadStep] ?? REREAD_SLOW_MS;
    rereadStep = Math.min(rereadStep + 1, REREAD_MS.length);
    setTimeout(() => void reread(), wait);
  };

  async function reread(): Promise<void> {
    // A write that is under way looks for itself. Otherwise hold writes off while looking.
    if (!pumping) {
      pumping = true;
      try {
        for (const part of PARTS) {
          if (!verified[part] && (await check(part, false)) === 'failed') break;
        }
      } finally {
        pumping = false;
      }
      // Changes made while this was looking found the pump taken.
      if (PARTS.some(unwritten)) void pump();
    }
    if (PARTS.some((part) => !verified[part])) rereadLater();
    else catchUp();
  }

  /**
   * What the page was started from can be ahead of the Even app's copy: the mirror often
   * holds the last changes of a page that was closed, or of one whose writes were refused.
   * The Even app's copy is the one that survives, so it is brought up to date without
   * waiting for the next change.
   */
  function catchUp(): void {
    if (!bridge || !latest) return;
    dirty = true;
    flush();
  }

  /** Sends what is waiting to the Even app, one value at a time. */
  async function pump(): Promise<void> {
    if (pumping || !bridge) return;
    pumping = true;
    try {
      for (;;) {
        while (reading) await reading;
        const part = PARTS.find(unwritten);
        if (!part) return;
        const outcome = await push(part);
        if (outcome === 'failed') {
          retryLater();
          return;
        }
        if (outcome === 'stored') {
          retryStep = 0;
          failures = 0;
          reported = false;
        }
      }
    } finally {
      pumping = false;
    }
  }

  /** Builds the values to store for whatever changed, and mirrors them to the WebView's own storage right away. */
  const stage = (state: AppState): void => {
    for (const part of PARTS) {
      const body = bodyOf(part, state);
      const forLocal = body !== localBody[part];
      const forRemote = !!bridge && body !== remoteBody[part];
      if (!forLocal && !forRemote) {
        built[part] = undefined;
        continue;
      }
      let job = built[part];
      if (job?.body !== body) {
        high = Math.max(Date.now(), high + 1);
        job = { body, savedAt: high, blob: seal(part, body, high, lineage[part].base, me) };
        built[part] = job;
        lineage[part].savedAt = high;
        // A new change gets the full run of retries again.
        retryStep = 0;
      }
      if (!forLocal) continue;
      const marked = unchecked(part);
      const mirror = marked ? seal(part, body, job.savedAt, lineage[part].base, me, true) : job.blob;
      if (writeLocal(STORAGE_KEYS[part], mirror)) {
        localBody[part] = body;
        localMarked[part] = marked;
      }
    }
  };

  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!dirty || !latest) return;
    stage(latest);
    if (!bridge) return;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
    void pump();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  /** Reads the Even app's values again and takes over what this page has not seen. */
  async function readAgain(quick: boolean): Promise<AppState | undefined> {
    const taken: Partial<Record<Part, { blob: Blob; raw: string }>> = {};
    // A quick look starts with the session: every step of a run changes it, the library hardly ever.
    // Not while a part was never read: saved data found late is taken library first, like at a
    // start, because a session without its library loses the runs of protocols it cannot find.
    const sessionFirst = quick && PARTS.every((part) => verified[part]);
    for (const part of sessionFirst ? (['session', 'library'] as const) : PARTS) {
      const readBefore = verified[part];
      const raw = await read(STORAGE_KEYS[part], 1);
      if (raw === undefined) break;
      const found = inspect(part, raw);
      if (!found || found === 'damaged') {
        if (sessionFirst && part === 'session') break;
      } else if (readBefore || !onNewer) {
        taken[part] = { blob: found, raw };
      } else {
        // Never read so far: saved data found late, not another copy's change. Taken over at
        // once, in the same breath as it was found, so that no other look can find it again.
        onNewer(adopt({ [part]: { blob: found, raw } }), 'late');
      }
    }
    // From here on the app has the data (it gets it now), so its saves count again.
    const handOut = waiting.size > 0;
    waiting.clear();
    if (taken.library || taken.session) return adopt(taken);
    return handOut ? latest : undefined;
  }

  return {
    async load() {
      const local = resolve({
        library: readLocal(STORAGE_KEYS.library),
        session: readLocal(STORAGE_KEYS.session),
        legacy: readLocal(STORAGE_KEYS.legacy),
      });
      for (const part of PARTS) {
        const mirrored = parseBlob(part, readLocal(STORAGE_KEYS[part]));
        if (!mirrored) continue;
        localBody[part] = JSON.stringify(mirrored.data);
        localMarked[part] = mirrored.unread === true;
      }

      const remote: Partial<Record<Part, Blob>> = {};
      let unread = false;
      let damaged = false;
      if (bridge) {
        // Once one value cannot be read the link is not answering: do not wait for the others too.
        const get = async (key: string): Promise<string | undefined> => {
          if (unread) return undefined;
          const raw = await read(key, READ_TRIES);
          if (raw === undefined) unread = true;
          return raw;
        };
        for (const part of PARTS) {
          const raw = await get(STORAGE_KEYS[part]);
          const blob = parseBlob(part, raw);
          if (raw && !blob) damaged = true;
          if (!blob) continue;
          remote[part] = blob;
          verified[part] = true;
          remoteBody[part] = JSON.stringify(blob.data);
        }
        if (!remote.library || !remote.session) {
          const raw = await get(STORAGE_KEYS.legacy);
          const legacy = parseLegacy(raw);
          if (raw && !legacy) damaged = true;
          for (const part of PARTS) remote[part] ??= legacy?.[part];
        }
      }

      const picked: Partial<Record<Part, Blob>> = {};
      for (const part of PARTS) {
        const theirs = remote[part];
        const mine = local[part];
        high = Math.max(high, theirs?.savedAt ?? 0, mine?.savedAt ?? 0);
        // The mirror wins only when it is a later version of the Even app's copy (the last
        // write before the page was closed often reaches the mirror alone). A mirror marked
        // as unread is a version of no saved copy at all. The stamps cannot show that against
        // a copy from an earlier version, which has none, so the mark decides.
        const mirrorWins =
          !!mine &&
          (!theirs ||
            (!mine.unread &&
              mine.savedAt > theirs.savedAt &&
              !replaces(theirs, { savedAt: mine.savedAt, base: mine.base, kin: [mine.writer] })));
        const blob = mirrorWins ? mine : theirs;
        if (!blob) continue;
        picked[part] = blob;
        // A marked mirror that was loaded for want of anything else is still not a version of
        // saved data: the first write looks for saved data as after a start from nothing.
        orphan[part] = mirrorWins && mine.unread === true;
        lineage[part] = {
          savedAt: blob.savedAt,
          base: mirrorWins ? Math.max(blob.base, theirs?.savedAt ?? 0) : blob.savedAt,
          kin: [me, blob.writer],
        };
      }

      latest = stateFrom(picked);
      // Only where the Even app's (older) copy was really read. An empty answer may be a read
      // that failed in there, and is asked again as late as possible: before the first change is written.
      if (!unread && PARTS.some((part) => picked[part] !== undefined && picked[part] === local[part] && remote[part] !== undefined)) {
        setTimeout(catchUp, SAVE_DELAY_MS);
      }
      const result: LoadResult = {};
      if (latest) result.state = latest;
      if (unread) {
        result.problem = READ_PROBLEM;
        rereadLater();
      } else if (damaged) result.problem = DAMAGED_PROBLEM;
      return result;
    },

    save(state) {
      // A part that is waiting to be handed out stays as it was read from the Even app.
      latest =
        waiting.size && latest
          ? assemble(waiting.has('library') ? latest : state, sessionOf(waiting.has('session') ? latest : state))
          : state;
      dirty = true;
      if (timer === undefined) timer = setTimeout(flush, SAVE_DELAY_MS);
    },

    flush,

    writtenByOther(raw) {
      const writer = parseBlob('session', raw)?.writer;
      return writer !== undefined && writer !== '' && writer !== me;
    },

    beat() {
      if (!bridge || beating) return;
      beating = true;
      // Stamped when it goes out, not when it was asked for: it may wait its turn behind a save.
      const send = () => bridge.setLocalStorage(STORAGE_KEYS.owner, `{"writer":${JSON.stringify(me)},"at":${Date.now()}}`);
      void bridgeCall(send, CALL_TIMEOUT_MS, 'storage')
        .catch(() => undefined)
        .then(() => {
          beating = false;
        });
    },

    async otherBeat() {
      const raw = await read(STORAGE_KEYS.owner, 1);
      if (!raw) return undefined;
      try {
        const mark: unknown = JSON.parse(raw);
        if (!isObject(mark) || typeof mark.writer !== 'string' || mark.writer === me) return undefined;
        const at = stampOf(mark.at);
        return at ? Date.now() - at : undefined;
      } catch {
        return undefined;
      }
    },

    reload(quick = false) {
      if (!bridge) return Promise.resolve(undefined);
      const result = readAgain(quick);
      const done: Promise<void> = result
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          if (reading === done) reading = undefined;
        });
      reading = done;
      return result;
    },
  };
}
