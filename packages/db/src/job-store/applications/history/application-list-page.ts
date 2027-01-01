import {
  ApplicationListQuerySchema,
  type ApplicationListPage,
  type ApplicationListQuery,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { fixedPlan } from "../../shared/statements";
import { applicationSendReviews } from "../../sends/records/application-send-review";
import { applicationIsLiveInLane } from "../../status/status";
import { type Row, COLUMNS } from "./application-rows";
import type { ApplicationContext } from "../preparation/application-context";
export function applicationListPage(
  context: Pick<ApplicationContext, "sql" | "toRows">,
) {
  const { sql, toRows } = context;
  return {
    listApplications(input: ApplicationListQuery = {}): ApplicationListPage {
      const query = ApplicationListQuerySchema.parse(input);
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      // The two lists Needs you shows beside its cards are lanes: the filled
      // forms to send, and the sends only the person can settle.
      const lane =
        query.state === "ready"
          ? "ready"
          : query.state === "uncertain"
            ? "unconfirmed"
            : null;
      if (lane) {
        clauses.push(applicationIsLiveInLane(lane));
      } else if (query.state !== null) {
        clauses.push(
          "CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END = ?",
        );
        params.push(query.state);
      }
      if (query.cursor !== null) {
        let cursor: unknown;
        try {
          cursor = JSON.parse(
            Buffer.from(query.cursor, "base64url").toString(),
          );
        } catch {
          throw new Error("Invalid applications page position.");
        }
        if (
          !Array.isArray(cursor) ||
          cursor.length !== 3 ||
          !Number.isSafeInteger(cursor[0]) ||
          !Number.isSafeInteger(cursor[1]) ||
          cursor[1] <= 0 ||
          cursor[2] !== query.state
        )
          throw new Error("Invalid applications page position.");
        clauses.push("(a.updated_at, a.id) < (?, ?)");
        params.push(cursor[0] as number, cursor[1] as number);
      }
      const records = sql(
        fixedPlan(`SELECT ${COLUMNS}
         FROM applications a JOIN jobs j ON j.id = a.job_id
         ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
         ORDER BY a.updated_at DESC, a.id DESC LIMIT ?`),
      ).all(...params, query.limit + 1) as Row[];
      const page = records.slice(0, query.limit);
      const last = page.at(-1);
      const reviews =
        lane === "unconfirmed" ? applicationSendReviews(sql) : null;
      return {
        rows: toRows(page).map((row) => {
          const review = reviews?.get(row.id);
          if (review?.uncertainCount) {
            const finding = review.receipt?.evidence.find(
              (entry) => entry.receiptCheck,
            );
            return {
              ...row,
              uncertainSendCount: review.uncertainCount,
              ...(finding?.receiptCheck
                ? {
                    receiptCheck: finding.receiptCheck,
                    receiptCheckNote: finding.summary,
                  }
                : {}),
            };
          }
          return row;
        }),
        nextCursor:
          records.length > query.limit && last
            ? Buffer.from(
                JSON.stringify([last.updated_at, last.id, query.state]),
              ).toString("base64url")
            : null,
      };
    },
  };
}
