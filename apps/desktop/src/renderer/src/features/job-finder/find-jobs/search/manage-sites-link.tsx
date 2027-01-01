import { TextLink } from "@renderer/components/ui/text-link";
import { Link } from "react-router-dom";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";

export function ManageSitesLink({ onClick }: { onClick?: () => void }) {
  return (
    <TextLink
      asChild
      className="inline-flex h-8 shrink-0 items-center whitespace-nowrap text-(length:--text-small) font-medium"
    >
      <Link onClick={onClick} to={JOB_FINDER_ROUTE_PATHS.profileSources}>
        Manage sites
      </Link>
    </TextLink>
  );
}
