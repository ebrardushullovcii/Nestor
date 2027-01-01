/** SQL expression stripping trailing " — Select..." / " - Select..." combobox placeholder suffixes. */
function stripSelectSuffixSql(expr: string): string {
  const trimmed = `rtrim(${expr})`;
  const lowered = `lower(${trimmed})`;
  return `rtrim(
    CASE
      WHEN ${lowered} LIKE '% — select...' OR ${lowered} LIKE '% – select...' OR ${lowered} LIKE '% - select...'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 12)
      WHEN ${lowered} LIKE '% — select…' OR ${lowered} LIKE '% – select…' OR ${lowered} LIKE '% - select…'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 10)
      WHEN ${lowered} LIKE '% — select' OR ${lowered} LIKE '% – select' OR ${lowered} LIKE '% - select'
        THEN substr(${trimmed}, 1, length(${trimmed}) - 9)
      ELSE ${trimmed}
    END
  )`;
}

export const RECONCILE_SITE_ACCESS_SQL = `
-- 3a. Reconcile job_sites wrongly marked 'needs_sign_in' solely from a legacy
-- non-auth Cloudflare/security check ('blocked') or search truncation ('healthy') card.
UPDATE job_sites
SET health = CASE
      WHEN EXISTS (
        SELECT 1 FROM needs_you t
        WHERE t.resolved_at IS NULL
          AND t.kind = 'sign_in'
          AND t.answer_key LIKE 'source-access:%'
          AND (
            t.answer_key = 'source-access:' || job_sites.id
            OR EXISTS (
              SELECT 1 FROM source_needs_you sn
              WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
            )
          )
          AND t.prompt LIKE '%Cloudflare%'
      ) THEN 'blocked'
      ELSE 'healthy'
    END,
    sign_in_state = CASE
      WHEN sign_in_state = 'required' THEN 'unknown'
      ELSE sign_in_state
    END
WHERE health = 'needs_sign_in'
  AND EXISTS (
    SELECT 1 FROM needs_you t
    WHERE t.resolved_at IS NULL
      AND t.kind = 'sign_in'
      AND t.answer_key LIKE 'source-access:%'
      AND (
        t.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn
          WHERE sn.task_id = t.id AND sn.source_id = job_sites.id
        )
      )
      AND (
        t.prompt LIKE '%Cloudflare%'
        OR t.prompt LIKE '%Stopped early after reading%'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM needs_you other
    WHERE other.resolved_at IS NULL
      AND other.kind = 'sign_in'
      AND other.answer_key LIKE 'source-access:%'
      AND (
        other.answer_key = 'source-access:' || job_sites.id
        OR EXISTS (
          SELECT 1 FROM source_needs_you sn2
          WHERE sn2.task_id = other.id AND sn2.source_id = job_sites.id
        )
      )
      AND other.prompt NOT LIKE '%Cloudflare%'
      AND other.prompt NOT LIKE '%Stopped early after reading%'
  );

-- 3b. Resolve stale source-access sign_in cards whose site is already healthy/signed_in
-- or whose prompt describes a search truncation or Cloudflare check rather than sign-in,
-- and resolve stale source-access captcha cards whose site is already healthy.
UPDATE needs_you
SET resolved_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE resolved_at IS NULL
  AND answer_key LIKE 'source-access:%'
  AND (
    (
      kind = 'sign_in'
      AND (
        prompt LIKE '%Stopped early after reading%'
        OR prompt LIKE '%Cloudflare%'
        OR EXISTS (
          SELECT 1 FROM job_sites s
          WHERE (
            needs_you.answer_key = 'source-access:' || s.id
            OR EXISTS (
              SELECT 1 FROM source_needs_you sn
              WHERE sn.task_id = needs_you.id AND sn.source_id = s.id
            )
          )
            AND (s.health = 'healthy' OR s.sign_in_state = 'signed_in')
        )
      )
    )
    OR (
      kind = 'captcha'
      AND EXISTS (
        SELECT 1 FROM job_sites s
        WHERE (
          needs_you.answer_key = 'source-access:' || s.id
          OR EXISTS (
            SELECT 1 FROM source_needs_you sn
            WHERE sn.task_id = needs_you.id AND sn.source_id = s.id
          )
        )
          AND s.health = 'healthy'
      )
    )
  );
`;

export const RECONCILE_APP_NEEDS_YOU_DEDUPE_SQL = `
-- 5. Deduplicate (application_id, task_id) rows in application_needs_you,
-- keeping the newest attempt (and deterministic field_key tie-break).
DELETE FROM application_needs_you
WHERE EXISTS (
  SELECT 1 FROM application_needs_you newer
  WHERE newer.application_id = application_needs_you.application_id
    AND newer.task_id = application_needs_you.task_id
    AND (
      newer.attempt > application_needs_you.attempt
      OR (
        newer.attempt = application_needs_you.attempt
        AND newer.field_key > application_needs_you.field_key
      )
    )
);
`;

export const RECONCILE_NEEDS_YOU_SUFFIXES_SQL = `
-- 10. Strip trailing " — Select..." / " - Select..." combobox placeholder suffixes
-- from existing open needs_you.prompt rows (and open question_context_json prompts).
UPDATE needs_you
SET prompt = ${stripSelectSuffixSql("prompt")},
    prompt_key = CASE
      WHEN prompt_key LIKE '% select' AND length(prompt_key) > 7
      THEN rtrim(substr(prompt_key, 1, length(prompt_key) - 7))
      ELSE prompt_key
    END
WHERE resolved_at IS NULL
  AND ${stripSelectSuffixSql("prompt")} <> prompt
  AND trim(${stripSelectSuffixSql("prompt")}) <> '';

UPDATE application_needs_you
SET question_context_json = json_set(
      question_context_json,
      '$.prompt',
      ${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")}
    )
WHERE question_context_json IS NOT NULL
  AND json_valid(question_context_json)
  AND json_extract(question_context_json, '$.prompt') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM needs_you t
    WHERE t.id = application_needs_you.task_id
      AND t.resolved_at IS NULL
  )
  AND ${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")} <> json_extract(question_context_json, '$.prompt')
  AND trim(${stripSelectSuffixSql("json_extract(question_context_json, '$.prompt')")}) <> '';
`;
