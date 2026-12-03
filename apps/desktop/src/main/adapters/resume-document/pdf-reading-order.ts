import type { ResumeDocumentBlock } from '@nestor/contracts'
import { classifyBlockKind } from '../resume-document-utils'

type PositionedBlock = ResumeDocumentBlock & { bbox: NonNullable<ResumeDocumentBlock['bbox']> }
type Section = ResumeDocumentBlock['sectionHint']

// Printed section titles only. In particular, the parser's hint for a body
// line (e.g. an uppercase employer or a university) does not make it a heading.
const headings = new Map<string, Section>()
const sectionTitles: Partial<Record<Section, string[]>> = {
  summary: [
    'About',
    'About Me',
    'About Myself',
    'Profile',
    'Summary',
    'Professional Summary',
    'Personal Profile',
  ],
  experience: ['Experience', 'Work Experience', 'Professional Experience', 'Employment'],
  education: ['Education', 'Education and Training'],
  skills: [
    'Skills',
    'Technical Skills',
    'Core Skills',
    'Key Skills',
    'Frameworks',
    'Tools',
    'Programming Languages',
  ],
  projects: ['Projects', 'Portfolio'],
  certifications: ['Certification', 'Certifications', 'License', 'Licenses'],
  languages: ['Languages', 'Language Skills', 'Spoken Languages'],
  contact: ['Contact', 'Contact Information'],
}
for (const [section, titles] of Object.entries(sectionTitles)) {
  for (const title of titles) headings.set(title.toLowerCase(), section as Section)
}

function headingSection(line: PositionedBlock): Section | undefined {
  return headings.get(line.text.trim().replace(/:$/, '').toLowerCase())
}

export function columnGap(fontHeight: number): number {
  return Math.max(18, 2 * fontHeight)
}

export function isBulletMarker(text: string): boolean {
  return ['•', '-', '▪', '●', '◦', '*'].includes(text.trim())
}

function right(block: PositionedBlock): number {
  return block.bbox.left + block.bbox.width
}

function sameRow(a: PositionedBlock, b: PositionedBlock): boolean {
  const tolerance = Math.max(2, Math.min(a.bbox.height, b.bbox.height) * 0.3)
  return (
    Math.abs(a.bbox.top - b.bbox.top) <= tolerance ||
    Math.abs(a.bbox.top + a.bbox.height - b.bbox.top - b.bbox.height) <= tolerance
  )
}

function physicalRows(lines: PositionedBlock[]): PositionedBlock[][] {
  const rows: PositionedBlock[][] = []
  for (const line of lines.sort((a, b) => a.bbox.top - b.bbox.top)) {
    const last = rows.at(-1)
    if (last && sameRow(last[0]!, line)) last.push(line)
    else rows.push([line])
  }
  return rows.map((row) => row.sort((a, b) => a.bbox.left - b.bbox.left))
}

interface ColumnBand {
  start: number
  end: number
  left: PositionedBlock[][]
  right: PositionedBlock[][]
}

// Paired cells, including dates at a tab stop, read across the row. Independent
// text columns share a gutter over several rows and have their own headings
// or text that continues on different baselines within the overlapping band.
function independentColumns(left: PositionedBlock[][], side: PositionedBlock[][]): boolean {
  const top = Math.max(left[0]![0]!.bbox.top, side[0]![0]!.bbox.top) - 2
  const bottom = Math.min(left.at(-1)![0]!.bbox.top, side.at(-1)![0]!.bbox.top) + 2
  const overlaps = (row: PositionedBlock[]) => row[0]!.bbox.top >= top && row[0]!.bbox.top <= bottom
  const a = left.filter(overlaps)
  const b = side.filter(overlaps)
  if (Math.min(a.length, b.length) < 2) return false
  const headed = (rows: PositionedBlock[][]) => rows.some((row) => row.some((line) => headingSection(line)))
  if (headed(left) && headed(side)) return true
  const staggered = (rows: PositionedBlock[][], other: PositionedBlock[][]) =>
    rows.some((row) => !other.some((peer) => sameRow(row[0]!, peer[0]!)))
  return staggered(a, b) && staggered(b, a)
}

function findColumnBand(rows: PositionedBlock[][], gutter: number): ColumnBand | undefined {
  let best: ColumnBand | undefined
  let bestScore = 0
  for (const margin of new Set(rows.flat().map((line) => line.bbox.left))) {
    let start = 0
    let left: PositionedBlock[][] = []
    let side: PositionedBlock[][] = []
    for (let i = 0; i <= rows.length; i++) {
      const row = rows[i]
      if (row && row.every((line) => line.bbox.left >= margin || right(line) <= margin - gutter)) {
        const l = row.filter((line) => line.bbox.left < margin)
        const r = row.slice(l.length)
        if (l.length) left.push(l)
        if (r.length) side.push(r)
      } else {
        const score = Math.min(left.length, side.length)
        if (score >= 2 && score > bestScore && independentColumns(left, side)) {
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

function joinRow(row: PositionedBlock[]): PositionedBlock {
  const first = row[0]!
  if (row.length === 1) return first
  const text = row.map((line) => line.text).join(' ')
  const left = first.bbox.left
  const top = Math.min(...row.map((line) => line.bbox.top))
  return {
    ...first,
    text,
    kind: classifyBlockKind(text),
    lineIds: row.flatMap((line) => line.lineIds ?? []),
    bbox: {
      left,
      top,
      width: Math.max(...row.map(right)) - left,
      height: Math.max(...row.map((line) => line.bbox.top + line.bbox.height)) - top,
    },
  }
}

function orderRows(rows: PositionedBlock[][], gutter: number, section?: Section): PositionedBlock[] {
  const band = findColumnBand(rows, gutter)
  const leading = band ? rows.slice(0, band.start) : rows
  const ordered = leading.map((row): PositionedBlock => {
    const line = joinRow(row)
    const heading = headingSection(line)
    if (heading) section = heading
    // The generic parser also calls all-uppercase text a heading.
    const kind = heading ? 'heading' : line.kind === 'heading' ? 'paragraph' : line.kind
    return {
      ...line,
      kind,
      sectionHint: line.kind === 'contact' ? line.sectionHint : (section ?? line.sectionHint),
    }
  })
  if (!band) return ordered
  return [
    ...ordered,
    ...orderRows(band.left, gutter, section),
    ...orderRows(band.right, gutter, section),
    ...orderRows(rows.slice(band.end), gutter, section ?? 'other'),
  ]
}

export function orderPdfPageBlocks(blocks: ResumeDocumentBlock[]): ResumeDocumentBlock[] {
  const lines = blocks.filter((block): block is PositionedBlock => block.bbox !== null)
  if (!lines.length) return blocks
  const heights = lines.map((line) => line.bbox.height).sort((a, b) => a - b)
  const ordered: ResumeDocumentBlock[] = orderRows(
    physicalRows(lines),
    columnGap(heights[Math.floor(heights.length / 2)]!),
  )
  ordered.push(...blocks.filter((block) => !block.bbox))
  return ordered.map((block, readingOrder) => ({ ...block, readingOrder }))
}
