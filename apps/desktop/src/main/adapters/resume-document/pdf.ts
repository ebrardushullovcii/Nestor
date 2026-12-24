import { readFile } from 'node:fs/promises'
import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs'
import { type ResumeDocumentBundle } from '@nestor/contracts'
import { extractPdfDocumentBundleWithMacOs } from '../resume-document-macos'
import {
  buildBundleFromPages,
  buildDocumentQualitySignal,
  createLineBlocks,
  normalizeExtractedText,
} from '../resume-document-utils'
import {
  buildPdfQualityWarnings,
  configurePdfJsWorker,
  createEmbeddedParserManifest,
  ensurePdfJsRuntimePolyfills,
  estimateInvalidUnicodeRatio,
} from './shared'
import type {
  ExtractResumeDocumentInput,
  PdfTextItem,
} from './types'
import type { ResumeParserWorkerRequest } from '@nestor/contracts'
import { displayBox, groupTextItemsIntoLines, readingViewport } from './pdf-text-geometry'
import { orderPdfPageBlocks } from './pdf-reading-order'

function isPdfTextItem(item: unknown): item is PdfTextItem {
  return (
    item !== null &&
    typeof item === 'object' &&
    'str' in item &&
    typeof (item as Record<string, unknown>).str === 'string' &&
    'transform' in item &&
    Array.isArray((item as Record<string, unknown>).transform)
  )
}

const PDFJS_CANVAS_POLYFILL_WARNING_PATTERN =
  /^Warning: (?:Cannot load "@napi-rs\/canvas"|Cannot polyfill `?(?:DOMMatrix|ImageData|Path2D)`?)/

export function isPdfJsCanvasPolyfillWarning(args: readonly unknown[]): boolean {
  const first = args[0]
  return typeof first === 'string' && PDFJS_CANVAS_POLYFILL_WARNING_PATTERN.test(first)
}

export async function runWithPdfJsCanvasWarningsSilenced<T>(
  operation: () => T | Promise<T>,
): Promise<T> {
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    if (isPdfJsCanvasPolyfillWarning(args)) {
      return
    }
    originalWarn.apply(console, args)
  }
  try {
    return await operation()
  } finally {
    console.warn = originalWarn
  }
}

let pdfJsModulePromise: Promise<typeof PdfJsModule> | null = null

export async function loadPdfJs(): Promise<typeof PdfJsModule> {
  if (!pdfJsModulePromise) {
    ensurePdfJsRuntimePolyfills()
    // pdfjs-dist's legacy Node build probes optional `@napi-rs/canvas` polyfills
    // at module-evaluation time and warns to stderr when canvas isn't present.
    // We only extract text here and never render canvases.
    pdfJsModulePromise = runWithPdfJsCanvasWarningsSilenced(async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
      configurePdfJsWorker(pdfjs)
      return pdfjs
    }).catch((error: unknown) => {
      pdfJsModulePromise = null
      throw error
    })
  }

  return pdfJsModulePromise
}

export async function extractPdfDocumentBundleWithPdfJs(
  filePath: string,
  input: ExtractResumeDocumentInput,
  request: ResumeParserWorkerRequest,
): Promise<ResumeDocumentBundle> {
  const pdfjs = await loadPdfJs()
  const rawBytes = await readFile(filePath)
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(rawBytes),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  })
  const document = await loadingTask.promise
  const pages: ResumeDocumentBundle['pages'] = []
  const blocks: ResumeDocumentBundle['blocks'] = []

  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const textContent = await page.getTextContent()
      const textItems = textContent.items.filter(isPdfTextItem)
      const reading = readingViewport(textItems, viewport)
      const lineEntries = groupTextItemsIntoLines(textItems, reading)
      const pageBlocks = orderPdfPageBlocks(createLineBlocks({
        pageNumber,
        lines: lineEntries.map((line, index) => ({
          text: line.text,
          bbox: line.bbox,
          readingOrder: index,
          confidence: line.confidence,
          readingOrderConfidence: line.readingOrderConfidence,
        })),
        parserKind: 'pdfjs_text',
        blockIdPrefix: `page_${pageNumber}_block`,
      })).map(block => block.bbox && reading !== viewport
        ? { ...block, bbox: displayBox(block.bbox, reading, viewport) } : block)
      const pageText = normalizeExtractedText(pageBlocks.map((block) => block.text).join('\n'))
      const pageQuality = buildDocumentQualitySignal({
        fullText: pageText,
        pages: [
          {
            pageNumber,
            text: pageText,
            charCount: pageText?.length ?? 0,
            parserKinds: ['pdfjs_text'],
            usedOcr: false,
            width: viewport.width,
            height: viewport.height,
            routeKind: 'native_first',
          },
        ],
        blocks: pageBlocks,
        readingOrderConfidence:
          pageBlocks.length > 0
            ? pageBlocks.reduce((sum, block) => sum + (block.readingOrderConfidence ?? 0.86), 0) / pageBlocks.length
            : 0.42,
        nativeTextCoverage: pageText ? 1 : 0,
        imageCoverageRatio: pageText ? 0.08 : 0.72,
        invalidUnicodeRatio: estimateInvalidUnicodeRatio(pageText),
      })
      const qualityWarnings: string[] = []

      if ((pageQuality.nativeTextCoverage ?? 1) < 0.35) {
        qualityWarnings.push('low_native_text_coverage')
      }

      if ((pageQuality.readingOrderConfidence ?? 1) < 0.6) {
        qualityWarnings.push('reading_order_uncertain')
      }

      pages.push({
        pageNumber,
        text: pageText,
        charCount: pageText?.length ?? 0,
        parserKinds: ['pdfjs_text'],
        usedOcr: false,
        width: viewport.width,
        height: viewport.height,
        routeKind: 'native_first',
        quality: pageQuality,
        qualityWarnings,
      })
      blocks.push(...pageBlocks)
    }
  } finally {
    await document.destroy()
  }

  const quality = buildDocumentQualitySignal({
    fullText: normalizeExtractedText(pages.map((page) => page.text ?? '').filter(Boolean).join('\n\n')),
    pages,
    blocks,
    readingOrderConfidence:
      blocks.length > 0
        ? blocks.reduce((sum, block) => sum + (block.readingOrderConfidence ?? 0.86), 0) / blocks.length
        : 0.42,
    nativeTextCoverage:
      pages.length > 0 ? pages.filter((page) => (page.text?.length ?? 0) > 0).length / pages.length : 0,
    imageCoverageRatio:
      pages.length > 0 ? pages.filter((page) => !page.text).length / pages.length : 1,
    invalidUnicodeRatio: estimateInvalidUnicodeRatio(
      normalizeExtractedText(pages.map((page) => page.text ?? '').join('\n\n')),
    ),
  })
  const qualityWarnings = buildPdfQualityWarnings({ pages, quality })

  return buildBundleFromPages({
    bundleId: input.bundleId,
    runId: input.runId,
    sourceResumeId: input.sourceResumeId,
    sourceFileKind: 'pdf',
    primaryParserKind: 'pdfjs_text',
    parserKinds: ['pdfjs_text'],
    warnings: qualityWarnings,
    pages,
    blocks,
    route: {
      routeKind: request.preferredRoute ?? 'native_first',
      triageReasons: ['embedded_pdfjs_layout_grouping', 'native_text_layer_available'],
      preferredExecutors: request.preferredExecutors,
      usedExecutors: ['pdfjs_text'],
    },
    parserManifest: createEmbeddedParserManifest({
      executorVersions: {
        pdfjs_text: process.versions.node,
      },
      runtimeLabel: 'node-pdfjs-parser',
      availableCapabilities: ['pdf_text_probe', 'layout_line_grouping'],
    }),
    quality,
    qualityWarnings,
  })
}

export async function extractMacOsPdfDocumentBundle(
  filePath: string,
  input: ExtractResumeDocumentInput,
  request: ResumeParserWorkerRequest,
): Promise<ResumeDocumentBundle> {
  let macOsBundle: ResumeDocumentBundle

  try {
    macOsBundle = await extractPdfDocumentBundleWithMacOs(filePath, input)
  } catch (error) {
    console.warn(
      `[ResumeImport] macOS native PDF parser unavailable, so the embedded PDF.js parser was used: ${error instanceof Error ? error.message : 'unknown error'}`,
    )
    return extractPdfDocumentBundleWithPdfJs(filePath, input, request)
  }

  const pages = macOsBundle.pages.map((page) => ({
    ...page,
    routeKind: request.preferredRoute ?? 'native_first',
    quality:
      page.quality ??
      buildDocumentQualitySignal({
        fullText: page.text,
        pages: [page],
        blocks: macOsBundle.blocks.filter((block) => block.pageNumber === page.pageNumber),
        readingOrderConfidence:
          macOsBundle.blocks
            .filter((block) => block.pageNumber === page.pageNumber)
            .reduce((sum, block, index, collection) => {
              if (collection.length === 0) {
                return 0.9
              }

              return sum + (block.readingOrderConfidence ?? 0.9)
            }, 0) /
          Math.max(1, macOsBundle.blocks.filter((block) => block.pageNumber === page.pageNumber).length),
        nativeTextCoverage: page.usedOcr ? 0.32 : 1,
        ocrConfidence: page.usedOcr ? 0.74 : null,
        imageCoverageRatio: page.usedOcr ? 0.82 : 0.08,
        invalidUnicodeRatio: estimateInvalidUnicodeRatio(page.text),
      }),
  }))
  const blocks = macOsBundle.blocks.map((block) => ({
    ...block,
    parserLineage: block.parserLineage ?? block.sourceParserKinds,
    readingOrderConfidence: block.readingOrderConfidence ?? (block.bbox ? 0.92 : 0.82),
    lineIds: block.lineIds ?? [block.id.replace('_block_', '_line_')],
    textSpan: block.textSpan ?? null,
  }))
  const quality =
    macOsBundle.quality ??
    buildDocumentQualitySignal({
      fullText: macOsBundle.fullText,
      pages,
      blocks,
      readingOrderConfidence:
        blocks.length > 0
          ? blocks.reduce((sum, block) => sum + (block.readingOrderConfidence ?? 0.88), 0) / blocks.length
          : 0.88,
      nativeTextCoverage:
        pages.length > 0 ? pages.filter((page) => !page.usedOcr).length / pages.length : 0,
      ocrConfidence: pages.some((page) => page.usedOcr) ? 0.74 : null,
      imageCoverageRatio:
        pages.length > 0 ? pages.filter((page) => page.usedOcr).length / pages.length : 0,
      invalidUnicodeRatio: estimateInvalidUnicodeRatio(macOsBundle.fullText),
    })
  const warnings = [...macOsBundle.warnings, ...buildPdfQualityWarnings({ pages, quality })]

  return buildBundleFromPages({
    bundleId: input.bundleId,
    runId: input.runId,
    sourceResumeId: input.sourceResumeId,
    sourceFileKind: 'pdf',
    primaryParserKind: macOsBundle.primaryParserKind,
    parserKinds: macOsBundle.parserKinds,
    warnings,
    pages,
    blocks,
    route: {
      routeKind: request.preferredRoute ?? 'native_first',
      triageReasons: pages.some((page) => page.usedOcr)
        ? ['macos_native_pdf_text', 'page_level_ocr_fallback']
        : ['macos_native_pdf_text'],
      preferredExecutors: request.preferredExecutors,
      usedExecutors: macOsBundle.parserKinds,
    },
    parserManifest: createEmbeddedParserManifest({
      executorVersions: {
        macos_pdfkit_text: process.versions.node,
        macos_vision_ocr: process.versions.node,
      },
      runtimeLabel: 'macos-swift-pdf-parser',
      availableCapabilities: ['pdf_native_text', 'page_level_ocr_fallback'],
    }),
    quality,
    qualityWarnings: buildPdfQualityWarnings({ pages, quality }),
  })
}

export async function getPdfPageCount(filePath: string): Promise<number> {
  const pdfjs = await loadPdfJs()
  const rawBytes = await readFile(filePath)
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(rawBytes),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  })
  const document = await loadingTask.promise

  try {
    return document.numPages
  } finally {
    await document.destroy()
  }
}


/** Measure actual printed text, including Chromium's page breaks. */
export async function inspectPdfLayout(filePath: string): Promise<{
  pageCount: number
  lastPageFillRatio: number
  /** Lines of text on the last page: what a writer over its target cuts. */
  lastPageLineCount: number
}> {
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(filePath)),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  })
  const document = await task.promise
  try {
    const page = await document.getPage(document.numPages)
    const viewport = page.getViewport({ scale: 1 })
    const text = await page.getTextContent()
    // Templates use 0.4–0.64 inch vertical margins; half an inch is a
    // deliberately approximate common printable area, not a word-count guess.
    const margin = 36
    const items = text.items.filter(isPdfTextItem).filter((item) => item.str.trim())
    const reading = readingViewport(items, viewport)
    const boxes = groupTextItemsIntoLines(items, reading).flatMap(line => line.bbox ? [displayBox(line.bbox, reading, viewport)] : [])
    const bottom = boxes.reduce((extent, box) => Math.max(extent, box.top + box.height), margin)
    const lastPageLineCount = new Set(boxes.map(box => Math.round(box.top))).size
    return { pageCount: document.numPages, lastPageFillRatio: Math.max(0, Math.min(1, (bottom - margin) / (viewport.height - 2 * margin))), lastPageLineCount }
  } finally {
    await document.destroy()
  }
}
