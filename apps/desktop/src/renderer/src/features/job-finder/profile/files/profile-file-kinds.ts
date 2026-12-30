import type { CandidateAssetKind } from "@nestor/contracts";

/**
 * The extra files Job Finder may attach to an application when a form asks
 * for one: a portfolio, a transcript, a certificate, a work sample. It used to
 * be its own "Documents" destination with three pickers per import (type,
 * consent, retention) and a confirm dialog before Trash. Nobody went there on
 * their own, and every file imported there was imported in order to be
 * attached. It is a Profile tab now, with one choice (what the file is), one
 * button, and a reversible Remove.
 */

export const kindOptions: readonly {
  value: CandidateAssetKind;
  label: string;
  mimes: readonly string[];
}[] = [
  {
    value: "portfolio",
    label: "Portfolio",
    mimes: [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "image/jpeg",
      "image/png",
      "image/webp",
      "text/plain",
    ],
  },
  {
    value: "work_sample",
    label: "Work sample",
    mimes: [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "image/jpeg",
      "image/png",
      "image/webp",
      "text/plain",
    ],
  },
  {
    value: "cover_letter",
    label: "Cover letter",
    mimes: [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "text/plain",
    ],
  },
  {
    value: "transcript",
    label: "Transcript",
    mimes: [
      "application/pdf",
      "text/plain",
      "text/vtt",
      "application/x-subrip",
    ],
  },
  {
    value: "certificate",
    label: "Certificate",
    mimes: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
  },
  {
    value: "image",
    label: "Image",
    mimes: ["image/jpeg", "image/png", "image/webp"],
  },
  {
    value: "other",
    label: "Other file",
    mimes: [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "image/jpeg",
      "image/png",
      "image/webp",
      "text/plain",
      "text/vtt",
      "application/x-subrip",
    ],
  },
];

export function formatKind(kind: CandidateAssetKind): string {
  return (
    kindOptions.find((option) => option.value === kind)?.label ??
    kind.replaceAll("_", " ")
  );
}
