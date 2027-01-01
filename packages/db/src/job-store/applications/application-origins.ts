import type { ApplicationContext } from "./preparation/application-context";
export function applicationOrigins(context: Pick<ApplicationContext, "sql">) {
  const { sql } = context;
  return {
    recordOrigin(id: number, origin: string): void {
      origin = new URL(origin).origin;
      if (!/^https?:/u.test(origin))
        throw new Error("An application site must use HTTP or HTTPS.");
      sql(
        "INSERT OR IGNORE INTO application_origins (application_id, origin) VALUES (?, ?)",
      ).run(id, origin);
    },

    originsForApplications(ids: readonly number[]): string[] {
      return (
        sql(
          "SELECT DISTINCT origin FROM application_origins WHERE application_id IN (SELECT value FROM json_each(?))",
        ).all(JSON.stringify(ids)) as Array<{ origin: string }>
      ).map((row) => row.origin);
    },

    /**
     * Whether an application not yet sent keeps its prepared form at this
     * exact address. Durable, so it still holds after a restart, when the
     * browser no longer knows which tabs it filled.
     */
    holdsFormAt(url: string): boolean {
      return Boolean(
        sql(
          `SELECT 1 FROM applications a JOIN application_details d ON d.application_id = a.id
           WHERE a.state NOT IN ('submitted', 'uncertain')
             AND json_extract(d.review_json, '$.pageUrl') = ? LIMIT 1`,
        ).get(url),
      );
    },
  };
}
