type ScopeValue =
  | string
  | number
  | boolean
  | null
  | readonly ScopeValue[]
  | { readonly [key: string]: ScopeValue };

/** Public, non-secret cache identity. Object key order is immaterial, array order is significant. */
export type EdenQueryScope = string | { readonly [key: string]: ScopeValue };

function canonical(value: ScopeValue, ancestors: Set<object>): ScopeValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;

  if (typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("Eden scopes require finite, acyclic JSON values");
  }

  ancestors.add(value);
  let result: ScopeValue;
  if (Array.isArray(value)) {
    result = Array.from(value, (item) => canonical(item, ancestors));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      Object.getOwnPropertySymbols(value).length
    ) {
      throw new TypeError("Eden scopes require plain objects with string keys");
    }
    result = Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(Reflect.get(value, key), ancestors)]),
    );
  }
  ancestors.delete(value);
  return result;
}

/** One scalar prevents TanStack partial matching across different accounts or permission sets. */
export function edenScopeKey(scope: EdenQueryScope): string {
  if (typeof scope !== "string" && (!scope || typeof scope !== "object" || Array.isArray(scope))) {
    throw new TypeError("Expected an Eden scope string or object");
  }
  return JSON.stringify(canonical(scope, new Set()));
}
