import { expect, test, vi } from "vitest";
import type { RawApplyPage } from "@nestor/contracts";
import { createKeyboardTools } from "./keyboard-tools";
import { buildApplyFormObservation } from "./apply/page-hands";
import recordedPage from "./apply/synthetic-page.snapshot.json";

test("keyboard schemas return malformed calls without acting, and preserve text and named keys", async () => {
  const typeKeys = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "Prishtina" }),
  );
  const pressKey = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "ArrowDown" }),
  );
  const observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        recordedPage as RawApplyPage,
        "2026-11-07T00:00:00.000Z",
      ),
    );
  const tools = createKeyboardTools({ typeKeys, pressKey }, observe);
  const run = (name: string, args: unknown) =>
    tools
      .find((tool) => tool.definition.function.name === name)!
      .execute(JSON.stringify(args), { step: 1 });
  for (const [name, args] of [
    ["type_keys", { ref: "c0", text: 3 }],
    ["type_keys", { text: "Prishtina" }],
    ["type_keys", { ref: "c0", text: "Prishtina", cap: 5 }],
    ["press_key", { key: 3 }],
    ["press_key", { ref: null, key: "Enter" }],
  ] as const)
    expect(await run(name, args)).toMatchObject({
      kind: "ok",
      status: "failed",
    });
  expect(typeKeys).not.toHaveBeenCalled();
  expect(pressKey).not.toHaveBeenCalled();
  expect(
    await run("type_keys", { ref: "c0", text: " Prishtina " }),
  ).toMatchObject({ status: "done" });
  expect(typeKeys).toHaveBeenCalledWith("c0", " Prishtina ");
  expect(
    await run("type_keys", { ref: "c0", text: "Remotive", replace: false }),
  ).toMatchObject({ status: "done" });
  expect(typeKeys).toHaveBeenCalledWith("c0", "Remotive", { replace: false });
  expect(
    await run("type_keys", { ref: "c0", text: "290000", replace: true }),
  ).toMatchObject({ status: "done" });
  expect(typeKeys).toHaveBeenCalledWith("c0", "290000", { replace: true });
  await run("press_key", { key: "ArrowDown" });
  expect(pressKey).toHaveBeenCalledWith(undefined, "ArrowDown");
});

test("type_keys reports fresh post-observe value discrepancies and committedCallingCode", async () => {
  let emailValue = "";
  let codeValue = "Kosovo (+386)";
  const observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        {
          ...(recordedPage as RawApplyPage),
          controls: [
            {
              index: 0,
              tagName: "input",
              inputType: "email",
              role: "",
              id: "email",
              name: "email",
              label: "Email",
              groupLabel: "",
              placeholder: "",
              autocomplete: "email",
              required: true,
              invalid: false,
              validationMessage: "",
              disabled: false,
              readOnly: false,
              visible: true,
              value: emailValue,
              checked: false,
              multiple: false,
              options: [],
              selectedOptionLabel: "",
            },
            {
              index: 1,
              tagName: "input",
              inputType: "text",
              role: "combobox",
              id: "dial_code",
              name: "dial_code",
              label: "Country Phone Code",
              groupLabel: "",
              placeholder: "",
              autocomplete: "",
              required: true,
              invalid: false,
              validationMessage: "",
              disabled: false,
              readOnly: true,
              visible: true,
              value: codeValue,
              checked: false,
              multiple: false,
              options: [],
              selectedOptionLabel: codeValue,
            },
          ],
        },
        "2026-12-07T00:00:00.000Z",
      ),
    );
  const typeKeys = vi.fn((ref: string, text: string) => {
    if (ref === "c0") {
      // Simulate a page script stripping "." from the email local-part.
      emailValue = text.replace(".", "");
    } else if (ref === "c1") {
      codeValue = "Kosovo (+383)";
    }
    return Promise.resolve({ ok: true as const, observedValue: text });
  });
  const pressKey = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "Enter" }),
  );
  const tools = createKeyboardTools({ typeKeys, pressKey }, observe);
  const run = (name: string, args: unknown) =>
    tools
      .find((tool) => tool.definition.function.name === name)!
      .execute(JSON.stringify(args), { step: 1 });

  const emailResult = await run("type_keys", {
    ref: "c0",
    text: "alex.rivera@example.test",
  });
  expect(emailResult.kind).toBe("ok");
  if (emailResult.kind === "ok") {
    expect(emailResult.content).toContain(
      'field now holds "alexrivera@example.test" (requested "alex.rivera@example.test")',
    );
    expect(emailResult.content).toContain('"value":"alexrivera@example.test"');
  }

  const codeResult = await run("type_keys", {
    ref: "c1",
    text: "+383",
  });
  expect(codeResult.kind).toBe("ok");
  if (codeResult.kind === "ok") {
    expect(codeResult.content).toContain('"committedCallingCode":"+383"');
  }
});

test("type_keys does not report a replacement control's state when a redraw reuses the positional ref", async () => {
  let replaced = false;
  const observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        {
          ...(recordedPage as RawApplyPage),
          controls: [
            replaced
              ? {
                  index: 0,
                  tagName: "input",
                  inputType: "text",
                  role: "combobox",
                  id: "other_phone_code",
                  name: "other_phone_code",
                  label: "Country Phone Code",
                  groupLabel: "",
                  placeholder: "",
                  autocomplete: "",
                  required: true,
                  invalid: false,
                  validationMessage: "",
                  disabled: false,
                  readOnly: true,
                  visible: true,
                  value: "Kosovo (+386)",
                  checked: false,
                  multiple: false,
                  options: [],
                  selectedOptionLabel: "Kosovo (+386)",
                }
              : {
                  index: 0,
                  tagName: "input",
                  inputType: "email",
                  role: "",
                  id: "email",
                  name: "email",
                  label: "Email",
                  groupLabel: "",
                  placeholder: "",
                  autocomplete: "email",
                  required: true,
                  invalid: false,
                  validationMessage: "",
                  disabled: false,
                  readOnly: false,
                  visible: true,
                  value: "",
                  checked: false,
                  multiple: false,
                  options: [],
                  selectedOptionLabel: "",
                },
          ],
        },
        "2026-12-07T00:00:00.000Z",
      ),
    );
  const typeKeys = vi.fn(() => {
    replaced = true;
    return Promise.resolve({
      ok: true as const,
      observedValue: "alex.rivera@example.test",
      controlState: { present: true, value: "alex.rivera@example.test" },
    });
  });
  const pressKey = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "Enter" }),
  );
  const tools = createKeyboardTools({ typeKeys, pressKey }, observe);
  const res = await tools
    .find((tool) => tool.definition.function.name === "type_keys")!
    .execute(
      JSON.stringify({ ref: "c0", text: "alex.rivera@example.test" }),
      { step: 1 },
    );
  expect(res.kind).toBe("ok");
  if (res.kind === "ok") {
    expect(res.content).not.toContain('field now holds "Kosovo (+386)"');
    expect(res.content).not.toContain('"committedCallingCode":"+386"');
    expect(res.content).toContain('"value":"alex.rivera@example.test"');
  }
});
