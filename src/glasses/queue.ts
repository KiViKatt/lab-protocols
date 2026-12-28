/**
 * One queue for every call that crosses to the phone app and the glasses. The link is a
 * single Bluetooth channel: overlapping calls (a display update racing a storage write)
 * can drop the connection, and one stuck call can hang for half a minute. So calls run
 * one after another, each with a time limit.
 */
export const CALL_TIMEOUT_MS = 6000;

/**
 * A call that timed out is still pending inside the phone app. One slow hop is simply
 * skipped over. A second timeout in a row means that kind of call is stuck, and from then
 * on calls of the same kind are held back: only one goes out per time limit, as a probe.
 * Without this every retry would stack one more call onto a link that is not answering.
 * Any answer to a call of that kind ends the hold. Should nothing ever answer, the hold
 * ends this many time limits after the stuck call started (30 s with the default limit,
 * the longest a single hop is known to hang).
 */
export const STUCK_WAIT_FACTOR = 5;

/**
 * How long a storage call keeps the link to itself. It ends in the phone app, and when it
 * is slow or hangs there, a screen update that is waiting goes out after this time instead
 * of after the call's full time limit: the wearer is looking at the screen, not at the
 * save. The storage call itself keeps its full limit. A shorter limit would make a slow
 * but working read at launch count as failed, and the app would start without saved data.
 */
export const STORAGE_YIELD_MS = 1500;

/**
 * The kind of call, by how far it travels. 'glasses' calls (display, sensors) go on over
 * Bluetooth; 'storage' calls end in the phone app. Either can stop answering while the
 * other still works, so timeouts are counted and calls held back per lane: two storage
 * calls that hang must not keep the next screen update from the glasses for 30 s.
 * Calls of one lane run in the order they were made. A waiting 'glasses' call goes ahead
 * of waiting 'storage' calls: what the wearer sees must not wait for a save.
 */
export type Lane = 'glasses' | 'storage';

export class BridgeTimeout extends Error {
  constructor() {
    super('glasses call timed out');
    this.name = 'BridgeTimeout';
  }
}

interface Waiting {
  lane: Lane;
  start: () => void;
}

interface Hold {
  /** Ends the hold if nothing has answered by then. */
  giveUp: ReturnType<typeof setTimeout>;
  /** When the next probe of this lane may go out. */
  probeAt: number;
}

const waiting: Waiting[] = [];
/** A call is out and has the link to itself. */
let busy = false;
/** Set while the call that has the link is a storage call past STORAGE_YIELD_MS: frees the link for a glasses call. */
let yieldLink: (() => void) | undefined;
/** Storage calls that are out and neither answered nor timed out. A second one is not sent on top (the link may have been handed on to a glasses call meanwhile). */
let storageOut = 0;
/** Calls in a row that hit their time limit, per lane. */
const timeouts: Record<Lane, number> = { glasses: 0, storage: 0 };
/** Lanes whose calls are held back, see STUCK_WAIT_FACTOR. */
const holds: Partial<Record<Lane, Hold>> = {};

function release(lane: Lane): void {
  const hold = holds[lane];
  if (!hold) return;
  clearTimeout(hold.giveUp);
  delete holds[lane];
}

/** Whether a waiting call may go out now. */
function ready(entry: Waiting, now: number): boolean {
  if (entry.lane === 'storage' && storageOut > 0) return false;
  const hold = holds[entry.lane];
  return !hold || now >= hold.probeAt;
}

/** Starts the next waiting call, if the link is free: the oldest glasses call that may go out, else the oldest storage call. */
function next(): void {
  const now = Date.now();
  const pick = (lane: Lane): number => waiting.findIndex((entry) => entry.lane === lane && ready(entry, now));
  if (busy) {
    // Only a storage call that has had its share gives way, and only to the glasses.
    if (yieldLink && pick('glasses') >= 0) yieldLink();
    return;
  }
  let index = pick('glasses');
  if (index < 0) index = pick('storage');
  if (index < 0) return;
  busy = true;
  const entry = waiting.splice(index, 1)[0];
  // A call let out of a held lane is the probe for this time limit.
  const hold = holds[entry.lane];
  if (hold) hold.probeAt = Infinity;
  entry.start();
}

/**
 * The link is known to work again (the glasses reported connected, or the app came to the
 * foreground on them): calls to the glasses need not be held back any longer.
 */
export function linkIsBack(): void {
  timeouts.glasses = 0;
  release('glasses');
  next();
}

export function bridgeCall<T>(call: () => Promise<T>, timeoutMs = CALL_TIMEOUT_MS, lane: Lane = 'glasses'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      let handedOn = false;
      let settled = false;
      let yieldTimer: ReturnType<typeof setTimeout> | undefined;
      const giveWay = () => handOn();
      /** Frees the link for the next call. Later calls (a late answer) only look for a call to start. */
      const handOn = () => {
        if (!handedOn) {
          handedOn = true;
          busy = false;
          clearTimeout(yieldTimer);
          if (yieldLink === giveWay) yieldLink = undefined;
        }
        next();
      };
      /** Answered or timed out: either way this call no longer counts as out. */
      const settle = () => {
        if (settled) return;
        settled = true;
        if (lane === 'storage') storageOut--;
      };
      if (lane === 'storage') {
        storageOut++;
        yieldTimer = setTimeout(() => {
          if (handedOn) return;
          yieldLink = giveWay;
          next();
        }, STORAGE_YIELD_MS);
      }
      const limit = setTimeout(() => {
        reject(new BridgeTimeout());
        settle();
        if (++timeouts[lane] >= 2) {
          // This call is the stuck one now. Whatever held the lane before is replaced.
          release(lane);
          holds[lane] = {
            probeAt: Date.now() + timeoutMs,
            giveUp: setTimeout(() => {
              release(lane);
              next();
            }, timeoutMs * (STUCK_WAIT_FACTOR - 1)),
          };
          // Nothing else may call next() when the probe falls due.
          setTimeout(next, timeoutMs);
        }
        handOn();
      }, timeoutMs);
      const answered = () => {
        clearTimeout(limit);
        settle();
        // Any answer, even a late one, shows this kind of call gets through again.
        timeouts[lane] = 0;
        release(lane);
        handOn();
      };
      let pending: Promise<T>;
      try {
        // Wrapped, so a method that answers with a plain value (not a promise) is an answer
        // like any other. Calling .then on it would throw in here and leave `busy` set for good.
        pending = Promise.resolve(call());
      } catch (error) {
        // Thrown before anything was sent: the link was not used, so this says nothing about
        // whether it answers and the timeout count stays as it is.
        clearTimeout(limit);
        settle();
        // If it was let out as a probe, it has probed nothing: the next one may try at once.
        const hold = holds[lane];
        if (hold && hold.probeAt === Infinity) hold.probeAt = 0;
        reject(error);
        handOn();
        return;
      }
      pending.then(
        (value) => {
          resolve(value);
          answered();
        },
        (error) => {
          reject(error);
          answered();
        },
      );
    };
    waiting.push({ lane, start });
    // Not started from inside the caller: it has not got its promise back yet.
    void Promise.resolve().then(next);
  });
}
