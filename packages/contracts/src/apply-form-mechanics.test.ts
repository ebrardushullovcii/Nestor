import { expect, test } from "vitest";
import { isVerificationCodeControl } from "./apply-form-mechanics";

test.each([
  ["postal_code", false],
  ["zip_code", false],
  ["country_code", false],
  ["phone_country_code", false],
  ["area_code", false],
  ["referral_code", false],
  ["promo_code", false],
  ["security-input-0", true],
  ["verification_code", true],
  ["otp_code", true],
  ["mfa_token", true],
  ["mfa", true],
  ["passcode", true],
  ["auth_code", true],
] as const)(
  "verification privacy for identifier %s is %s",
  (identifier, expected) => {
    const control = {
      autocomplete: "",
      label: "",
      placeholder: "",
      name: "",
      id: "",
    };
    expect(isVerificationCodeControl({ ...control, name: identifier })).toBe(
      expected,
    );
    expect(isVerificationCodeControl({ ...control, id: identifier })).toBe(
      expected,
    );
  },
);
