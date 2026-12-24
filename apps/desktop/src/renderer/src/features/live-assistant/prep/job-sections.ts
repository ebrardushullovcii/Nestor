export type JobSection = "role" | "company" | "roles";

/** The job's own pages during a call, named the same in the call and the popup. */
export const JOB_SECTIONS: {
  value: JobSection;
  label: string;
  ariaLabel?: string;
}[] = [
  { value: "role", label: "Brief" },
  { value: "company", label: "Company" },
  { value: "roles", label: "Roles", ariaLabel: "Other roles" },
];
