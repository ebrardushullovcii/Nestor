import type { RefObject } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import type { ListPaneProps } from "../list-pane-props";

export function useListPagination<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  sentinel: RefObject<HTMLDivElement | null>,
) {
  const { hasMore, onLoadMore } = props;
  useEffectWhileKeptRouteShown(() => {
    const node = sentinel.current;
    if (!node || !hasMore) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore, props.rows.length]);
}
