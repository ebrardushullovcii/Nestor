import type { Task } from "./needs-you";

/**
 * Combine model-linked questions for display while preserving the exact
 * answer groups used by Save. The key contains country, employer scope,
 * input type and fact identity, in order.
 */
export function groupAnswerCards(
  reusable: readonly Task[],
  hasDraft: (id: number) => boolean,
  keyOf: (task: Task) => string,
) {
  const open = new Set(reusable.map((task) => task.id));
  const keys = new Map<number, string>();
  const groups = new Map<string, Task[]>();
  for (const task of reusable) {
    const key = keyOf(task);
    keys.set(task.id, key);
    const members = groups.get(key);
    if (members) members.push(task);
    else groups.set(key, [task]);
  }
  // Country and employer-prompt scope: the first two parts of the key.
  const scope = (key: string) =>
    JSON.stringify((JSON.parse(key) as unknown[]).slice(0, 2));
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    let at = key;
    for (let next = parent.get(at); next; next = parent.get(at)) at = next;
    if (key !== at) parent.set(key, at);
    return at;
  };
  const join = (from: string, to: string) => {
    const [a, b] = [root(from), root(to)];
    if (a !== b) parent.set(a, b);
  };
  const byId = new Map(reusable.map((task) => [task.id, task]));
  for (const task of reusable) {
    const target =
      task.same_as_task_id == null
        ? undefined
        : byId.get(task.same_as_task_id);
    if (!target) continue;
    // The asking model said this question asks the same fact as the one it
    // names. Its fact key was written separately, so a different spelling (or
    // a different key altogether) never undoes that link. The member joins
    // the card without taking its answer: its own form's model reads the
    // answer on recheck and fits it to its own wording, choices and terms.
    const [from, to] = [keys.get(task.id)!, keys.get(target.id)!];
    if (scope(from) === scope(to)) join(from, to);
  }
  // The same canonical fact the asking models named, asked in another control.
  const byFact = new Map<string, string>();
  for (const key of groups.keys()) {
    const [country, named, , identity] = JSON.parse(key) as [
      unknown,
      unknown,
      unknown,
      [string, string],
    ];
    if (identity[0] !== "fact") continue;
    const fact = JSON.stringify([country, named, identity]);
    const first = byFact.get(fact);
    if (first) join(key, first);
    else byFact.set(fact, key);
  }
  const linked = new Map<string, Task[]>();
  for (const [key, members] of groups) {
    const at = root(key);
    const existing = linked.get(at);
    if (existing) existing.push(...members);
    else linked.set(at, [...members]);
  }
  // The earliest question leads; it is usually the one the others named.
  for (const members of linked.values()) members.sort((a, b) => a.id - b.id);
  // A question may acquire a sibling after the person starts typing. Keep
  // their editor as the lead and never combine two independent drafts.
  const cards = [...linked.values()].flatMap((members) => {
    const editing = members.filter((m) => !m.parked_at && hasDraft(m.id));
    if (!editing.length) return [members];
    return [
      [editing[0]!, ...members.filter((m) => !editing.includes(m))],
      ...editing.slice(1).map((m) => [m]),
    ];
  });
  return { open, cards };
}
