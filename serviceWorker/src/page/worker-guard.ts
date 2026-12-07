// F-56 (T-857): window.Worker stays Purple's when another script assigns its own after Purple's.
//
// The behavior of the reference script (its window.Worker getter and setter, isValidWorker and reinsertWorkers),
// reimplemented, no code copied (docs/research.md). Purple's WorkerInjector extends the Worker the page had when
// Purple ran, so a script that replaced it before is kept in the chain. One that assigns window.Worker
// after Purple:
// - with a class built on Purple's: taken (both run);
// - with TwitchNoSub's class (its markers, REINSERT) built on another Worker: that class is put on top of Purple's,
//   its constructor and its prototype, and taken (both run);
// - with another class whose source names Twitch (CONFLICTS: another Twitch worker hook, which would replace Purple's
//   code in the player's worker): refused, Purple's stays;
// - with anything else: taken.
export const CONFLICTS = ["twitch", "isVariantA"];
export const REINSERT = ["isVariantA", "besuper/", "${patch_url}"];

export type GuardOutcome = "chained" | "reinserted" | "refused" | "replaced";

const sourceOf = (fn: unknown): string => {
  try {
    return Function.prototype.toString.call(fn);
  } catch {
    return "";
  }
};

// the constructors from `value` down its chain, before `stop` or the end
function chainOf(value: Function, stop: Function | null): Function[] {
  const chain: Function[] = [];
  let current: any = value;
  while (typeof current === "function" && current !== stop && current !== Function.prototype && chain.length < 32) {
    chain.push(current);
    current = Object.getPrototypeOf(current);
  }
  return chain;
}

// true when `value` is `base` or a class built on it
export function buildsOn(value: Function, base: Function): boolean {
  let current: any = value;
  for (let i = 0; i < 32 && typeof current === "function"; i++) {
    if (current === base) return true;
    current = Object.getPrototypeOf(current);
  }
  return false;
}

// what to do with a Worker assigned after Purple's (`purple`); for "reinserted", the classes are already moved
export function judgeWorker(value: unknown, purple: Function, native: Function | null): GuardOutcome {
  if (typeof value !== "function") return "replaced";
  if (buildsOn(value, purple)) return "chained";
  const chain = chainOf(value, native);
  const sources = chain.map(sourceOf);
  const reinsert = chain.filter((_, i) => REINSERT.some((marker) => sources[i].includes(marker)));
  if (reinsert.length) {
    // the deepest of TwitchNoSub's classes goes on top of Purple's; the ones above it keep their parents
    const deepest = reinsert[reinsert.length - 1] as any;
    try {
      Object.setPrototypeOf(deepest, purple);
      if (deepest.prototype && purple.prototype) Object.setPrototypeOf(deepest.prototype, purple.prototype);
      return "reinserted";
    } catch {
      return "replaced";
    }
  }
  if (sources.some((source) => CONFLICTS.some((marker) => source.includes(marker)))) return "refused";
  return "replaced";
}

// window.Worker as a getter and setter that judge each assignment; `enabled` read at each one (guardWorker); `mask`
// gives the getter and setter a native-looking toString (F-51)
export function guardWorker(
  win: any,
  purple: Function,
  native: Function | null,
  enabled: () => boolean,
  noted: (outcome: GuardOutcome) => void,
  mask: <T>(fn: T, name: string) => T = (fn) => fn,
): boolean {
  let current: unknown = win.Worker;
  try {
    Object.defineProperty(win, "Worker", {
      configurable: true,
      enumerable: false,
      get: mask(() => current, "get Worker"),
      set: mask((value: unknown) => {
        let outcome: GuardOutcome = "replaced";
        try {
          outcome = enabled() ? judgeWorker(value, purple, native) : "replaced";
        } catch {
          outcome = "replaced";
        }
        if (outcome !== "refused") current = value;
        try {
          noted(outcome);
        } catch {
          // the log is not worth the worker
        }
      }, "set Worker"),
    });
    return true;
  } catch {
    return false;
  }
}
