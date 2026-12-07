// F-51 (T-853): Purple's page hooks answer toString as native functions (the reference script's maskAsNative).
import { describe, expect, test } from "bun:test";
import { maskAsNative } from "../../../src/page/mask-native";

describe("maskAsNative", () => {
  test("toString and String() give the native form; Function.prototype.toString.call the source; the function still works", () => {
    const hook = maskAsNative(function (a: number) {
      return a + 1;
    }, "fetch");
    expect(hook.toString()).toBe("function fetch() { [native code] }");
    expect(String(hook)).toBe("function fetch() { [native code] }");
    expect(Function.prototype.toString.call(hook)).toContain("a + 1");
    expect(hook(1)).toBe(2);
    expect(Object.keys(hook)).toEqual([]);
  });

  test("the setting read at each call: off, the source", () => {
    let on = true;
    const hook = maskAsNative(() => 1, "open", () => on);
    expect(hook.toString()).toContain("[native code]");
    on = false;
    expect(hook.toString()).toContain("=> 1");
  });

  test("a class (Worker) and a value that is not a function", () => {
    class Injector {}
    expect(maskAsNative(Injector, "Worker").toString()).toBe("function Worker() { [native code] }");
    expect(maskAsNative(undefined, "remove")).toBeUndefined();
    const frozen = Object.freeze(function frozenFn() {});
    expect(() => maskAsNative(frozen, "x")).not.toThrow();
  });
});
