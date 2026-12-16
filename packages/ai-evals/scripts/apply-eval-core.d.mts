export declare const APPLY_EVAL_GROUPS: Readonly<Record<string, readonly string[]>>;
export declare const SUPERSEDED_REPLAY_FILES: ReadonlySet<string>;
export declare const DEFAULT_REPLAY_DIRECTORY: string;

export interface ParsedApplyEvalArgs {
  help: boolean;
  list: boolean;
  selectedGroups: string[];
  output: string | undefined;
}

export interface SharedApplyEvalFile {
  file: string;
  groups: string[];
}

export interface ApplyEvalPlan {
  selectedGroups: string[];
  resolvedGroups: Record<string, string[]>;
  files: string[];
  sharedFiles: SharedApplyEvalFile[];
  emptyGroups: string[];
  missingFiles: string[];
}

export interface VitestAssertionResultLike {
  status: string;
  fullName?: string;
  title?: string;
  failureMessages?: string[];
}

export interface VitestSuiteResultLike {
  name: string;
  status: string;
  message?: string;
  assertionResults?: VitestAssertionResultLike[];
}

export interface VitestReportLike {
  success?: boolean;
  testResults?: VitestSuiteResultLike[];
}

export interface ApplyEvalGroupSummary {
  files: number;
  passedFiles: number;
  failedFiles: number;
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  failedFilePaths: string[];
}

export interface ApplyEvalTotals {
  files: number;
  passedFiles: number;
  failedFiles: number;
  passed: number;
  failed: number;
  skipped: number;
  total: number;
}

export interface ApplyEvalSummary {
  offline: true;
  success: boolean;
  durationMs: number;
  selectedGroups: string[];
  totals: ApplyEvalTotals;
  sharedFiles: SharedApplyEvalFile[];
  groups: Record<string, ApplyEvalGroupSummary>;
  missingResults: string[];
  emptySuites: string[];
  failedSuites: Array<{ file: string; message: string }>;
  failedTests: Array<{ file: string; fullName: string; failureMessages: string[] }>;
  cost: {
    inputTokenTarget: number;
    callTarget: number;
    measurement: string;
  };
  rawReport: string;
}

export declare function formatApplyEvalHelp(
  groups?: Readonly<Record<string, readonly string[]>>,
): string;
export declare function parseApplyEvalArgs(
  argv: readonly string[],
  validGroupNames?: readonly string[],
): ParsedApplyEvalArgs;
export declare function resolveSafeOutputDirectory(root: string, outputArg: string): string;
export declare function sanitizeOfflineEnv(
  baseEnv: NodeJS.ProcessEnv,
): Record<string, string | undefined>;
export declare function normalizePosixPath(filePath: string): string;
export declare function resolveApplyEvalPlan(input: {
  root: string;
  selectedGroups: readonly string[];
  groups?: Readonly<Record<string, readonly string[]>>;
  replayDirectory?: string | null;
  supersededReplayFiles?: ReadonlySet<string>;
}): ApplyEvalPlan;
export declare function summarizeApplyEvalRun(input: {
  root: string;
  selectedGroups: readonly string[];
  resolvedGroups: Readonly<Record<string, readonly string[]>>;
  files: readonly string[];
  sharedFiles?: readonly SharedApplyEvalFile[];
  vitestStatus: number | null;
  vitestResult: VitestReportLike;
  durationMs: number;
  rawReport: string;
}): ApplyEvalSummary;
