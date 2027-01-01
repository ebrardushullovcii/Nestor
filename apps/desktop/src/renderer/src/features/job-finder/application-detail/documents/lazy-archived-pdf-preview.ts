import { lazy } from "react";

export const ArchivedPdfPreview = lazy(() =>
  import("./archived-pdf-preview").then(({ ArchivedPdfPreview }) => ({
    default: ArchivedPdfPreview,
  })),
);
