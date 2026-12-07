// F-51 (T-853): Purple's page hooks answer toString as the browser's own functions do.
//
// The behavior of the reference script (maskAsNative, 2026-04), reimplemented, no code copied (docs/research.md): a
// page script that reads fetch.toString() (or XMLHttpRequest.prototype.open's, or Worker's) to see whether something
// replaced it gets "function fetch() { [native code] }". Function.prototype.toString.call still gives the source
// (F-31's check of what another script replaced reads it that way). `enabled` is read at each call: the hooks are
// installed before the settings arrive.
export function maskAsNative<T>(fn: T, name: string, enabled: () => boolean = () => true): T {
  if (typeof fn !== "function") return fn;
  try {
    Object.defineProperty(fn, "toString", {
      configurable: true,
      writable: true,
      enumerable: false,
      value: function toString() {
        return enabled() ? `function ${name}() { [native code] }` : Function.prototype.toString.call(fn);
      },
    });
  } catch {
    // a function that takes no property keeps its own toString
  }
  return fn;
}
