export type ApplicationStepResult<T> =
  T extends Generator<unknown, infer Result, unknown> ? Result : never;

/**
 * A step yields exactly where the attempt used to await. Step boundaries do
 * not suspend the attempt, including when a step stops before its first wait.
 */
export function* waitFor<T>(operation: T): Generator<T, Awaited<T>, unknown> {
  return (yield operation) as Awaited<T>;
}

export async function runApplicationSteps<Result>(
  steps: Generator<unknown, Result, unknown>,
): Promise<Result> {
  let next = steps.next();
  while (!next.done) {
    let value: unknown;
    try {
      value = await next.value;
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(value);
  }
  return next.value;
}
