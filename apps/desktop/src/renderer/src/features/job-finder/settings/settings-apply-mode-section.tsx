import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { APPLY_MODE_OPTIONS, ChoiceCards } from "../shared/choice-cards";
import { SettingsSectionHeading } from "./settings-section-heading";
import { Switch } from "@renderer/components/ui/switch";
import type {
  ApplicationSalaryDisclosureRule,
  ApplicationApplyMode,
} from "@nestor/contracts";

/**
 * What every Apply and Apply to all does from now on, said once the choice
 * has saved, so the person reads which mode the next journey will use.
 */
const SAVED_MODE_SENTENCE: Record<ApplicationApplyMode, string> = {
  confirm_before_submit:
    "Saved. Apply fills in each form and attaches your resume; you press Send.",
  autonomous_submit:
    "Saved. From now on Apply fills in and sends each application, and pauses only when it needs you.",
};

/** What each mode does, on hover or keyboard focus of its card. */
const APPLY_MODE_HINT: Record<ApplicationApplyMode, string> = {
  confirm_before_submit:
    "Fill in for me: Apply fills each form and attaches your resume, then stops on the filled page so you review it and press Send.",
  autonomous_submit:
    "Send for me: Apply fills in and sends each application itself, and pauses only for something only you have (a missing fact, a sign-in, a step it couldn’t finish).",
};

const applyModeOptions = APPLY_MODE_OPTIONS.map((option) => ({
  ...option,
  hint: APPLY_MODE_HINT[option.id],
}));

/** Runs a save now, turning a synchronous throw into a rejected promise. */
function startSave(save: () => void | Promise<void>): Promise<void> {
  try {
    return Promise.resolve(save());
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

type ModeSaveState = {
  status: "idle" | "saving" | "saved" | "failed";
  message: string | null;
};

/**
 * The two application defaults. The task-specific permission is
 * assembled when an application starts; Settings stores only the person's
 * ordinary choice, never an empty authority envelope.
 *
 * The mode is one switch (ADR 0022): pressing a card saves it. It used to
 * wait for a separate Save button further down, and a person who picked
 * "Send for me" and went back to Home lost the choice without a word; the
 * next Apply to all then ran in the old mode.
 */
type ApplyModeProps = {
  headingId?: string;
  mode: ApplicationApplyMode;
  onSave: (input: { mode: ApplicationApplyMode }) => void | Promise<void>;
  salaryDisclosure?: ApplicationSalaryDisclosureRule | undefined;
  onSaveSalaryDisclosure?:
    | ((value: ApplicationSalaryDisclosureRule) => Promise<void>)
    | undefined;
  convertSalaryCurrency?: boolean | undefined;
  onSaveConvertSalaryCurrency?: ((value: boolean) => Promise<void>) | undefined;
  isSaving?: boolean;
  /** Optional starting setups rendered at the top of the Applying panel. */
  topSlot?: ReactNode;
  /** What an application writes, rendered inside this one Applying panel. */
  children?: ReactNode;
};

export function SettingsApplyModeSection(props: ApplyModeProps) {
  const { headingId, isSaving = false, mode, onSave } = props;
  const pay = usePaySettings(props, isSaving);
  const [selectedMode, setSelectedMode] = useState(mode);
  const [modeSave, setModeSave] = useState<ModeSaveState>({
    status: "idle",
    message: null,
  });
  const modeSaving = modeSave.status === "saving";

  useEffect(() => {
    setSelectedMode(mode);
  }, [mode]);
  const chooseMode = (value: ApplicationApplyMode) => {
    if (isSaving || modeSaving) return;
    if (value === mode && modeSave.status !== "failed") {
      setSelectedMode(value);
      return;
    }
    const previous = mode;
    setSelectedMode(value);
    setModeSave({ status: "saving", message: null });
    void startSave(() =>
      onSave({
        mode: value,
      }),
    ).then(
      () => {
        setModeSave({ status: "saved", message: SAVED_MODE_SENTENCE[value] });
      },
      () => {
        setSelectedMode(previous);
        setModeSave({
          status: "failed",
          message:
            "That did not save, so Apply still uses the mode shown. Try again.",
        });
      },
    );
  };

  return (
    <section className="grid min-w-0 content-start gap-4">
      <SettingsSectionHeading
        description="What Apply does. Your choice saves as soon as you pick it, and every Apply and Apply to all uses it until you change it here."
        id={headingId}
        title="Applying"
      />

      {props.topSlot}

      <ChoiceCards
        aria-label="Default application mode"
        disabled={isSaving || modeSaving}
        onChange={chooseMode}
        options={applyModeOptions}
        value={selectedMode}
      />
      {modeSave.message ? (
        <p
          className={
            modeSave.status === "failed"
              ? "text-sm leading-5 text-destructive"
              : "text-sm leading-5 text-(--success-text)"
          }
          data-apply-mode-save-state={modeSave.status}
          role={modeSave.status === "failed" ? "alert" : "status"}
        >
          {modeSave.message}
        </p>
      ) : null}

      <p className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft">
        Job Finder follows your browser permissions for sign-in and account
        creation. The vault stores and types passwords privately, including
        generated passwords for new accounts. It can read emailed verification
        codes in your signed-in mailbox. Steps it cannot complete stay open for
        you.
      </p>

      <PaySettings pay={pay} isSaving={isSaving} />
      {props.children}
    </section>
  );
}

function usePaySettings(props: ApplyModeProps, isSaving: boolean) {
  const payId = useId();
  const payDescriptionId = useId();
  const currencyId = useId();
  const currencyDescriptionId = useId();
  const [payChoice, setPayChoice] = useState(
    props.salaryDisclosure ?? "pause_for_user",
  );
  const [paySaving, setPaySaving] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  useEffect(() => {
    setPayChoice(props.salaryDisclosure ?? "pause_for_user");
  }, [props.salaryDisclosure]);
  const [convertCurrency, setConvertCurrency] = useState(
    props.convertSalaryCurrency !== false,
  );
  const [currencySaving, setCurrencySaving] = useState(false);
  const [currencyError, setCurrencyError] = useState<string | null>(null);
  useEffect(() => {
    setConvertCurrency(props.convertSalaryCurrency !== false);
  }, [props.convertSalaryCurrency]);
  const choosePay = (checked: boolean) => {
    if (paySaving || isSaving || !props.onSaveSalaryDisclosure) return;
    const previous = payChoice;
    const next = checked ? "answer_from_profile" : "pause_for_user";
    setPayChoice(next);
    setPaySaving(true);
    setPayError(null);
    void props
      .onSaveSalaryDisclosure(next)
      .catch(() => {
        setPayChoice(previous);
        setPayError("Your pay choice did not save. Try again.");
      })
      .finally(() => setPaySaving(false));
  };
  const chooseConvertCurrency = (checked: boolean) => {
    if (currencySaving || isSaving || !props.onSaveConvertSalaryCurrency)
      return;
    const previous = convertCurrency;
    setConvertCurrency(checked);
    setCurrencySaving(true);
    setCurrencyError(null);
    void props
      .onSaveConvertSalaryCurrency(checked)
      .catch(() => {
        setConvertCurrency(previous);
        setCurrencyError(
          "Your currency conversion choice did not save. Try again.",
        );
      })
      .finally(() => setCurrencySaving(false));
  };
  return {
    ids: { payId, payDescriptionId, currencyId, currencyDescriptionId },
    disclosure: {
      payChoice,
      paySaving,
      payError,
      choosePay,
      enabled: Boolean(props.onSaveSalaryDisclosure),
    },
    currency: {
      convertCurrency,
      currencySaving,
      currencyError,
      chooseConvertCurrency,
      enabled: Boolean(props.onSaveConvertSalaryCurrency),
    },
  };
}

function PaySettings({
  pay,
  isSaving,
}: {
  pay: ReturnType<typeof usePaySettings>;
  isSaving: boolean;
}) {
  const { payId, payDescriptionId, currencyId, currencyDescriptionId } =
    pay.ids;
  const { payChoice, paySaving, payError, choosePay } = pay.disclosure;
  const {
    convertCurrency,
    currencySaving,
    currencyError,
    chooseConvertCurrency,
  } = pay.currency;
  return (
    <div className="grid gap-2 border-t border-(--border) pt-4">
      <div className="flex items-start justify-between gap-6">
        <label
          className="max-w-[70ch] text-(length:--text-body) font-medium text-foreground"
          htmlFor={payId}
        >
          Let Job Finder answer expected and current pay questions
        </label>
        <Switch
          id={payId}
          checked={payChoice === "answer_from_profile"}
          disabled={isSaving || paySaving || !pay.disclosure.enabled}
          aria-describedby={payDescriptionId}
          onCheckedChange={choosePay}
        />
      </div>
      <p
        id={payDescriptionId}
        className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft"
      >
        Includes pay history. Off: optional pay fields stay blank; required
        questions wait for you. On: answers use your saved facts. Expected pay
        never answers current pay. Your choice saves when you change it.
      </p>
      {payError ? (
        <p role="alert" className="text-sm text-destructive">
          {payError}
        </p>
      ) : null}

      <div className="mt-2 grid gap-2">
        <div className="flex items-start justify-between gap-6">
          <label
            className="max-w-[70ch] text-(length:--text-body) font-medium text-foreground"
            htmlFor={currencyId}
          >
            Convert saved pay to the employer’s currency
          </label>
          <Switch
            id={currencyId}
            checked={convertCurrency}
            disabled={isSaving || currencySaving || !pay.currency.enabled}
            aria-describedby={currencyDescriptionId}
            onCheckedChange={chooseConvertCurrency}
          />
        </div>
        <p
          id={currencyDescriptionId}
          className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft"
        >
          On (default): when a form asks for pay in another currency, Apply
          converts your saved pay to the employer’s requested currency and notes
          the rate used. Off: Apply pauses and asks you once instead. Your
          choice saves when you change it.
        </p>
        {currencyError ? (
          <p role="alert" className="text-sm text-destructive">
            {currencyError}
          </p>
        ) : null}
      </div>
    </div>
  );
}
