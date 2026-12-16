import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PdfTextItem, PdfTextLineEntry } from './types'
import { columnGap, isBulletMarker } from './pdf-reading-order'

type Viewport = ReturnType<PDFPageProxy['getViewport']>
type Box = NonNullable<PdfTextLineEntry['bbox']>
type Point = [number, number]

// PDF.js documents these results as coordinate pairs but types them as arrays.
function viewportPoint(view: Pick<Viewport, 'convertToViewportPoint'>, x: number, y: number): Point {
  return view.convertToViewportPoint(x, y) as Point
}

// Read in the dominant text direction. A /Rotate page can contain either
// sideways source text or a compensating text matrix that makes it upright.
export function readingViewport(items: PdfTextItem[], display: Viewport): Viewport {
  const weights = [0, 0, 0, 0]
  for (const item of items) {
    const [a, b] = item.transform
    if (!Number.isFinite(a) || !Number.isFinite(b) || (!a && !b)) continue
    const turn = (Math.round(Math.atan2(b!, a!) / (Math.PI / 2)) + 4) % 4
    weights[turn] = weights[turn]! + item.str.trim().length
  }
  const rotation = 90 * weights.indexOf(Math.max(...weights))
  return rotation === display.rotation ? display : display.clone({ rotation })
}

export function displayBox(box: Box, from: Viewport, to: Viewport): Box {
  if (from === to) return box
  const point = (x: number, y: number) => {
    const [px, py] = from.convertToPdfPoint(x, y) as Point
    return viewportPoint(to, px, py)
  }
  const [x1, y1] = point(box.left, box.top)
  const [x2, y2] = point(box.left + box.width, box.top + box.height)
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  }
}

interface Fragment {
  text: string
  left: number
  right: number
  top: number
  bottom: number
}

type TextRun = Pick<PdfTextItem, 'str' | 'transform'> & Partial<Pick<PdfTextItem, 'width' | 'height'>>

export function groupTextItemsIntoLines(
  items: TextRun[],
  viewport: Pick<Viewport, 'convertToViewportPoint'>,
): PdfTextLineEntry[] {
  const groups: { baseline: number; fragments: Fragment[] }[] = []
  const unpositioned: PdfTextLineEntry[] = []
  for (const item of items) {
    const [a = 0, b = 0, c = 0, d = 0, x, y] = item.transform
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) {
      if (item.str.trim())
        unpositioned.push({ text: item.str, bbox: null, confidence: 0.72, readingOrderConfidence: null })
      continue
    }
    const width = Number.isFinite(item.width) ? Math.max(0, item.width ?? 0) : 0
    const fontHeight = Math.hypot(c, d)
    const height =
      item.height !== undefined && Number.isFinite(item.height) && item.height > 0
        ? item.height
        : Number.isFinite(fontHeight) && fontHeight > 0
          ? fontHeight
          : 10
    const advance = Math.hypot(a, b)
    const dx = advance && Number.isFinite(advance) ? a / advance : 1
    const dy = advance && Number.isFinite(advance) ? b / advance : 0
    const upX = fontHeight && Number.isFinite(fontHeight) ? c / fontHeight : -dy
    const upY = fontHeight && Number.isFinite(fontHeight) ? d / fontHeight : dx
    const [left, baseline] = viewportPoint(viewport, x, y)
    const [endX, endY] = viewportPoint(viewport, x + width * dx, y + width * dy)
    const [upLeft, upTop] = viewportPoint(viewport, x + height * upX, y + height * upY)
    const xs = [left, endX, upLeft, endX + (upLeft - left)]
    const ys = [baseline, endY, upTop, endY + (upTop - baseline)]
    let group = groups.find((row) => Math.abs(row.baseline - baseline) <= 3)
    if (!group) {
      group = { baseline, fragments: [] }
      groups.push(group)
    }
    group.fragments.push({
      text: item.str,
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
    })
  }

  const lines: PdfTextLineEntry[] = []
  for (const { fragments } of groups.sort((a, b) => a.baseline - b.baseline)) {
    let line: Fragment | undefined
    let space = false
    const emit = (fragment: Fragment) =>
      lines.push({
        text: fragment.text.replace(/\s+/g, ' ').trim(),
        bbox: {
          left: fragment.left,
          top: fragment.top,
          width: fragment.right - fragment.left,
          height: fragment.bottom - fragment.top,
        },
        confidence: 0.72,
        readingOrderConfidence: 0.88,
      })
    for (const part of fragments.sort((a, b) => a.left - b.left)) {
      if (!part.text.trim()) {
        space ||= part.text.length > 0
        continue
      }
      const height = part.bottom - part.top
      const gap = line ? part.left - line.right : 0
      if (!line || (gap > columnGap(height) && !isBulletMarker(line.text))) {
        if (line) emit(line)
        line = { ...part }
      } else {
        const closingPunctuation = /^(?:[,.;:!?](?=\s|$)|[)}\]])/.test(part.text)
        if (space || (gap > Math.max(2, height * 0.18) && !closingPunctuation)) line.text += ' '
        line.text += part.text
        line.right = Math.max(line.right, part.right)
        line.top = Math.min(line.top, part.top)
        line.bottom = Math.max(line.bottom, part.bottom)
      }
      space = false
    }
    if (line) emit(line)
  }
  return [...lines, ...unpositioned]
}
