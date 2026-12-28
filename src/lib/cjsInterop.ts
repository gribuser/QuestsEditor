export function cjsDefault<T>(mod: T | { default: T }): T {
  if (mod && typeof mod === "object" && "default" in (mod as object)) {
    const def = (mod as { default?: T }).default;
    if (def) {
      return def;
    }
  }
  return mod as T;
}
