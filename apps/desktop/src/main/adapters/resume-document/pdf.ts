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
  PdfTextLineEntry,
} from './types'
import type { ResumeParserWorkerRequest } from '@nestor/contracts'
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

function joinPdfLineText(items: readonly PdfTextItem[]): string {
  let text = ''
  let previousRight: number | null = null

  for (const item of items) {
    const itemText = item.str
    const x = item.transform[4] ?? 0
    const width = Math.max(0, item.width ?? 0)
    const height = Math.abs(item.height ?? 0) || 10
    const gap = previousRight == null ? 0 : x - previousRight
    const startsWithPunctuation = /^[,.;:!?)}\]]/.test(itemText)

    if (text.length > 0 && gap > Math.max(2, height * 0.18) && !startsWithPunctuation && !text.endsWith(' ')) {
      text += ' '
    }

    text += itemText
    previousRight = x + width
  }

  return text.replace(/\s+/g, ' ').trim()
}

function groupTextItemsIntoLines(items: PdfTextItem[], pageHeight: number): PdfTextLineEntry[] {
  const groups: Array<{ y: number; items: PdfTextItem[] }> = []
  const yTolerance = 4

  for (const item of items) {
    const itemY = item.transform[5]
    if (typeof itemY !== 'number') {
      continue
    }

    const group = groups.find((entry) => Math.abs(entry.y - itemY) <= yTolerance)

    if (group) {
      group.items.push(item)
      continue
    }

    groups.push({ y: itemY, items: [item] })
  }

  return groups.sort((a, b) => b.y - a.y).flatMap(group => {
    const segments: PdfTextItem[][] = []
    let segment: PdfTextItem[] = []
    let previousRight: number | undefined
    let whitespace: PdfTextItem[] = []
    for (const item of group.items.sort((a, b) => (a.transform[4] ?? 0) - (b.transform[4] ?? 0))) {
      if (!item.str.trim()) {
        whitespace.push(item)
        continue
      }
      const x = item.transform[4] ?? 0
      const height = Math.abs(item.height) || 10
      if (previousRight !== undefined && x - previousRight > height) {
        segments.push(segment)
        segment = []
      }
      // PDF.js may supply the entire column gutter as one space item.
      if (segment.length) segment.push(...whitespace)
      segment.push(item)
      whitespace = []
      previousRight = x + item.width
    }
    if (segment.length) segments.push(segment)
    return segments.map(items => {
      const left = Math.min(...items.map(item => item.transform[4] ?? 0))
      const right = Math.max(...items.map(item => (item.transform[4] ?? 0) + item.width))
      const bottom = Math.max(...items.map(item => pageHeight - (item.transform[5] ?? 0)))
      const top = Math.max(0, Math.min(...items.map(item => pageHeight - (item.transform[5] ?? 0) - (Math.abs(item.height) || 10))))
      return {
        text: joinPdfLineText(items),
        bbox: { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) },
        confidence: 0.72,
        readingOrderConfidence: items.length > 1 ? 0.88 : 0.8,
      }
    })
  })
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

async function loadPdfJs(): Promise<typeof PdfJsModule> {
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
      const lineEntries = groupTextItemsIntoLines(textItems, viewport.height)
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
      }))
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
    const bottom = items.reduce((extent, item) =>
      Math.max(extent, viewport.height - (item.transform[5] ?? 0)), margin)
    const lastPageLineCount = new Set(items.map((item) => Math.round(item.transform[5] ?? 0))).size
    return { pageCount: document.numPages, lastPageFillRatio: Math.max(0, Math.min(1, (bottom - margin) / (viewport.height - 2 * margin))), lastPageLineCount }
  } finally {
    await document.destroy()
  }
}
