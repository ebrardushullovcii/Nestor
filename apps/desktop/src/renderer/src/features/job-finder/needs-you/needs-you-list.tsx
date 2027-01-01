import { LIST_DETAIL_REGION_ID, ListDetailLayout } from "../lists";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { NeedsListDetail } from "./list/detail/needs-list-detail";
import type { NeedsViewProps } from "./needs-view-props";
import type { useTriage } from "./workbench/use-triage";

import { NeedsListRows } from "./list/rows/needs-list-rows";
import { NeedsListTop } from "./list/needs-list-top";
import { useNeedsListModel } from "./list/use-needs-list-model";
export function NeedsYouList(
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> },
) {
  const model = useNeedsListModel(props);
  const {
    opening: { sheet },
    presentation: { showingSheet },
  } = model;
  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topContent={<NeedsListTop model={model} props={props} />}
    >
      <ListDetailLayout
        detailId={LIST_DETAIL_REGION_ID}
        sheet={{ open: showingSheet, onClose: sheet.close }}
        list={<NeedsListRows model={model} />}
        detail={
          <NeedsListDetail
            {...model.filters}
            {...model.focus}
            {...model.tasks}
            {...model.actions}
            {...model.applications}
            {...model.selection}
            {...model.walkState}
            rows={model.sites.rows}
            sheet={sheet}
          />
        }
      />
    </LockedScreenLayout>
  );
}
