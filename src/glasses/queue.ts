/**
 * One queue for every call that crosses to the phone app and the glasses. The link is a
 * single Bluetooth channel: overlapping calls (a display update racing a storage write)
 * can drop the connection, and one stuck call can hang for half a minute. So calls run
 * strictly one after another, each with a time limit.
 */
let tail: Promise<unknown> = Promise.resolve();

export const CALL_TIMEOUT_MS = 6000;

export class BridgeTimeout extends Error {
  constructor() {
    super('glasses call timed out');
    this.name = 'BridgeTimeout';
  }
}

export function bridgeCall<T>(call: () => Promise<T>, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  const run = (): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new BridgeTimeout()), timeoutMs);
      call().then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  const result = tail.then(run, run);
  // The queue itself never rejects, so one failed call does not block the ones behind it.
  tail = result.catch(() => undefined);
  return result;
}
