/** A copy of `value` without the properties `keys`. */
export function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const k of keys) Reflect.deleteProperty(copy, k);
  return copy;
}
