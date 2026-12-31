export function uniqueByKey<TValue>(
  values: readonly TValue[],
  getKey: (value: TValue) => string,
): TValue[] {
  const seen = new Set<string>();

  return values.flatMap((value) => {
    const key = getKey(value);

    if (!key || seen.has(key)) {
      return [];
    }

    seen.add(key);
    return [value];
  });
}
