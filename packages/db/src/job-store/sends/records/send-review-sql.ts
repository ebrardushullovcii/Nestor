/**
 * The version of the send reviews (application-send-review.ts) as one SQL
 * value: its revision table, plus what another connection committed. Kept in
 * this leaf file so the reviews and the status rule, which import each
 * other's neighbours, read the very same expression.
 */
export const SEND_REVIEW_VERSION_SQL = `(SELECT revision || ':' || data_version
  FROM temp.send_review_revision, pragma_data_version)`;

/**
 * The states whose sends the ledger reviews (application-send-review.ts): an
 * application that stopped, failed or was left unsure of a send. Kept here
 * for the same reason as the version above.
 */
export const SEND_REVIEW_STATES_SQL = "('stopped','failed','uncertain')";
