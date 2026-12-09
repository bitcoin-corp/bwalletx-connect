/**
 * `instanceof` for an error class that the hosted copy (runtime.ts) may also throw: its class object is its own, so a
 * plain check would miss it. A subclass still checks the prototype chain only.
 */
export function isNamedError(base: unknown, ctor: unknown, v: unknown, name: string): boolean {
  return Function.prototype[Symbol.hasInstance].call(ctor, v) || (ctor === base && v instanceof Error && v.name === name);
}
