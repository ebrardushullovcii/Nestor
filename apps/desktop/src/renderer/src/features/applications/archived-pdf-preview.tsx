import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type PDFDocumentLoadingTask,
  type RenderTask,
} from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  ResumePaper,
} from "../shortlisted/resume-preview";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function PdfPage(props: {
  pdf: PDFDocumentProxy;
  number: number;
  onError: () => void;
}) {
  const { pdf, number, onError } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let active = true;
    let render: RenderTask | undefined;
    void pdf
      .getPage(number)
      .then(async (page) => {
        if (!active) return;
        const unscaled = page.getViewport({ scale: 1 });
        // Keep the full page, including non-letter originals, inside its paper.
        const scale = Math.min(
          PAGE_WIDTH / unscaled.width,
          PAGE_HEIGHT / unscaled.height,
        );
        const viewport = page.getViewport({
          scale: scale * window.devicePixelRatio,
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        render = page.render({ canvas, viewport });
        await render.promise;
      })
      .catch(() => {
        if (active) onError();
      });
    return () => {
      active = false;
      render?.cancel();
    };
  }, [pdf, number, onError]);
  return (
    <div className="min-h-0 flex-1">
      <canvas
        aria-label={`PDF page ${number}`}
        ref={ref}
        role="img"
        className="size-full object-contain"
      />
    </div>
  );
}

export default function ArchivedPdfPreview(props: {
  id: number;
  onUnavailable: () => void;
}) {
  const { id, onUnavailable } = props;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => setFailed(true), []);
  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    void window.nestor.jobFinder
      .previewApplicationResume({ id })
      .then(async (data) => {
        if (!active) return;
        if (!data) {
          onUnavailable();
          return;
        }
        task = getDocument({ data, isEvalSupported: false });
        const document = await task.promise;
        if (active) setPdf(document);
      })
      .catch(() => {
        if (active) onError();
      });
    return () => {
      active = false;
      void task?.destroy().catch(() => undefined);
    };
  }, [id, onUnavailable, onError]);

  if (failed || !pdf)
    return (
      <p className="text-sm text-foreground-soft" role="status">
        {failed
          ? "The inline preview is unavailable. Use Open PDF to view the file."
          : "Opening the PDF…"}
      </p>
    );
  return (
    <div className="flex h-[min(65vh,42rem)] min-w-0 flex-col">
      <ResumePaper fitOnOpen pageCount={pdf.numPages} label="Archived PDF">
        {Array.from({ length: pdf.numPages }, (_, index) => (
          <PdfPage key={index} pdf={pdf} number={index + 1} onError={onError} />
        ))}
      </ResumePaper>
    </div>
  );
}
