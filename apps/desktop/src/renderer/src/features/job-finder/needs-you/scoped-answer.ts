import type {
  NeedsYouAnswerScope,
  ProfileAnswerTarget,
} from "@nestor/contracts";

export type ScopedAnswer = {
  answer: string;
  scope: NeedsYouAnswerScope;
  target: ProfileAnswerTarget | null;
  applicationIds: number[];
  draftRevision: number;
};
