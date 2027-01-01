import {
  CircleAlert,
  CircleHelp,
  Clock,
  Compass,
  FileCheck,
  FileText,
  Globe,
  Inbox,
  LogIn,
  MessageCircleQuestion,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  UserRound,
  type LucideIcon,
} from "lucide-react";

const STEP_ICONS: Record<string, LucideIcon> = {
  "ai-account": Sparkles,
  setup: UserRound,
  "needs-you-questions": MessageCircleQuestion,
  "needs-you-sign-ins": LogIn,
  "signed-out-boards": LogIn,
  "needs-you-site-profiles": Globe,
  "needs-you-checks": ShieldCheck,
  "needs-you-application-handoffs": Globe,
  "needs-you-ready": Send,
  "shortlisted-needs-approval": FileCheck,
  "reply-matches": Inbox,
  "follow-ups": Clock,
  unconfirmed: CircleHelp,
  quiet: Clock,
  apply: Send,
  triage: Compass,
  "search-paused": Search,
  "search-stopped": Search,
  "fit-pending": Search,
  review: FileText,
};

/** What kind of step it is, at a glance; the words say it too. */
export function HomeStepIcon({ id }: { id: string }) {
  const Icon =
    STEP_ICONS[id] ?? (id.includes("failed") ? CircleAlert : FileText);
  return <Icon aria-hidden className="size-4 shrink-0 text-foreground-soft" />;
}
