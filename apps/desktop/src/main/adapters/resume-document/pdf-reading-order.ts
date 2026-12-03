import type { ResumeDocumentBlock } from '@nestor/contracts'
import { classifyBlockKind } from '../resume-document-utils'

type PositionedBlock = ResumeDocumentBlock & { bbox: NonNullable<ResumeDocumentBlock['bbox']> }

function right(block: PositionedBlock): number {
  return block.bbox.left + block.bbox.width
}

function isHeading(block: PositionedBlock): boolean {
  return block.text.toLowerCase() === block.sectionHint ||
    (block.kind === 'heading' && block.text.toLowerCase() !== block.text.toUpperCase())
}

interface ColumnBand {
  start: number
  end: number
  left: PositionedBlock[]
  right: PositionedBlock[]
}

// Look for a vertical gutter through part of the page. A full-width heading
// or footer can cross that gutter without collapsing the two columns below it.
function findColumnBand(lines: PositionedBlock[], gutter: number): ColumnBand | undefined {
  let best: ColumnBand | undefined
  let bestScore = 0
  for (const margin of new Set(lines.map(line => line.bbox.left))) {
    let start = 0
    let left: PositionedBlock[] = []
    let side: PositionedBlock[] = []
    for (let i = 0; i <= lines.length; i++) {
      const line = lines[i]
      if (line && line.bbox.left >= margin) {
        side.push(line)
      } else if (line && right(line) <= margin - gutter) {
        left.push(line)
      } else {
        const score = Math.min(left.length, side.length)
        if (score >= 2 && score > bestScore && columnsOverlap(left, side, gutter)) {
          best = { start, end: i, left, right: side }
          bestScore = score
        }
        start = i + 1
        left = []
        side = []
      }
    }
  }
  return best
}

function columnsOverlap(left: PositionedBlock[], side: PositionedBlock[], gutter: number): boolean {
  const top = Math.max(left[0]!.bbox.top, side[0]!.bbox.top)
  const bottom = Math.min(...[left, side].map(column => {
    const last = column[column.length - 1]!.bbox
    return last.top + last.height
  }))
  if (bottom - top < gutter) return false

  // A flush-right date on each role row follows its title in reading order.
  // An independent column can have its own headings or staggered baselines.
  const alignedRight = side.every(line => Math.abs(right(line) - right(side[0]!)) < gutter / 4)
  return !alignedRight || side.some(line =>
    isHeading(line) || !left.some(other => Math.abs(line.bbox.top - other.bbox.top) < gutter / 3))
}

function columnFlows(lines: PositionedBlock[], gutter: number): PositionedBlock[][] {
  if (!lines.length) return []
  const band = findColumnBand(lines, gutter)
  if (!band) return [lines]
  return [
    ...columnFlows(lines.slice(0, band.start), gutter),
    ...columnFlows(band.left, gutter),
    ...columnFlows(band.right, gutter),
    ...columnFlows(lines.slice(band.end), gutter),
  ]
}

// A repeated flush-right label (such as a role's dates) can be a separate
// text box on the same printed row. Rejoin those rows within their own flow.
function joinRowLabels(column: PositionedBlock[], gutter: number): PositionedBlock[] {
  const labels = column.filter((line, i) => {
    const previous = column[i - 1]
    return previous && line.bbox.left >= right(previous) + gutter && !isHeading(line) &&
      Math.abs(line.bbox.top - previous.bbox.top) <= gutter / 4
  })
  const joined = new Set(labels.filter(line => labels.some(other =>
    Math.abs(right(line) - right(other)) <= gutter / 4 &&
    Math.abs(line.bbox.left - other.bbox.left) > gutter / 4)))
  const rows: PositionedBlock[] = []
  for (const line of column) {
    const previous = rows[rows.length - 1]
    if (previous && joined.has(line)) {
      const text = previous.text + ' ' + line.text
      const top = Math.min(previous.bbox.top, line.bbox.top)
      rows[rows.length - 1] = {
        ...previous, text, kind: classifyBlockKind(text),
        lineIds: [...previous.lineIds ?? [], ...line.lineIds ?? []],
        bbox: {
          left: previous.bbox.left, top, width: right(line) - previous.bbox.left,
          height: Math.max(previous.bbox.top + previous.bbox.height, line.bbox.top + line.bbox.height) - top,
        },
      }
    } else {
      rows.push(line)
    }
  }
  return rows
}

export function orderPdfPageBlocks(blocks: ResumeDocumentBlock[]): ResumeDocumentBlock[] {
  const lines = blocks.filter((block): block is PositionedBlock => block.bbox !== null)
  if (!lines.length) return blocks
  lines.sort((a, b) => a.bbox.top - b.bbox.top || a.bbox.left - b.bbox.left)
  const heights = lines.map(line => line.bbox.height).sort((a, b) => a - b)
  const gutter = Math.max(4, heights[Math.floor(heights.length / 2)]!)
  const ordered: ResumeDocumentBlock[] = columnFlows(lines, gutter).flatMap((column, index) => {
    // After leaving a column, unheaded body text has no governing section.
    let section: ResumeDocumentBlock['sectionHint'] | undefined = index === 0 ? undefined : 'other'
    return joinRowLabels(column, gutter).map(block => {
      const heading = isHeading(block)
      if (heading) {
        section = block.sectionHint === 'identity' || block.sectionHint === 'other' ? undefined : block.sectionHint
      }
      return {
        ...block,
        kind: heading ? 'heading' as const : block.kind,
        sectionHint: block.kind === 'contact' ? block.sectionHint : section ?? block.sectionHint,
      }
    })
  })
  // Sidecars can append link destinations with no visible text rectangle.
  ordered.push(...blocks.filter(block => !block.bbox))
  return ordered.map((block, readingOrder) => ({ ...block, readingOrder }))
}
