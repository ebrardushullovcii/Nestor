import type { PatchProfileInput } from "@nestor/contracts";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { cn } from "@renderer/lib/cn";
import { FactInput } from "./profile-fact-input";
import type { useProfileFacts } from "./use-profile-answers";
import { TEXT_FACTS } from "./use-profile-answers";

export function ProfileApplicationFacts({
  facts,
  fields,
  patch,
}: {
  facts: ReturnType<typeof useProfileFacts>;
  fields:
    | NonNullable<ReturnType<typeof useProfileFacts>["overview"]>["fields"]
    | undefined;
  patch: (input: PatchProfileInput) => Promise<boolean>;
}) {
  return (
    <section aria-label="Application facts" className="grid gap-5">
      <h3 className="font-medium">Application facts</h3>
      {facts.error ? (
        <p className="text-sm text-(--warning-text)" role="alert">
          {facts.error}
        </p>
      ) : null}
      {TEXT_FACTS.map((fact) => (
        <FactInput
          disabled={!fields}
          hint={fact.hint}
          key={fact.field}
          label={fact.label}
          multiline={fact.multiline}
          onSave={(value) => patch({ fields: { [fact.field]: value || null } })}
          value={fields?.[fact.field] ?? ""}
        />
      ))}
      <div className="grid gap-2">
        <span className="text-sm font-medium" id="ai-screening-consent">
          AI screening or recorded AI interviews
        </span>
        <div
          aria-labelledby="ai-screening-consent"
          className="flex flex-wrap gap-1.5"
          role="group"
        >
          {(
            [
              [true, "I consent"],
              [false, "I don't consent"],
              [null, "Not set"],
            ] as const
          ).map(([value, label]) => {
            const on =
              (fields?.["applicationFacts.aiScreeningConsent"] ?? null) ===
              value;
            return (
              <button
                aria-pressed={on}
                className={cn(
                  FILTER_CHIP_CLASS,
                  on && FILTER_CHIP_ACTIVE_CLASS,
                )}
                disabled={!fields || on}
                key={label}
                onClick={() =>
                  void patch({
                    fields: { "applicationFacts.aiScreeningConsent": value },
                  })
                }
                type="button"
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="grid gap-1">
        <span className="text-sm font-medium">
          Work authorization in your own words
        </span>
        <p className="whitespace-pre-wrap text-sm text-foreground-soft">
          {fields?.["workEligibility.workAuthorizationInOwnWords"] ??
            "Not set. Add it in Preferences, or answer it once in Needs you."}
        </p>
      </div>
    </section>
  );
}
