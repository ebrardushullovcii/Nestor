export interface NextStep {
  id: string;
  text: string;
  detail?: string;
  action: string;
  to: string;
  links?: { label: string; to: string }[];
  /** The number the step's text names, exposed as `data-count` for checks. */
  count?: number;
}
