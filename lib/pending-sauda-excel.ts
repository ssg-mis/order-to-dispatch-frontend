"use client"

/**
 * CP Pending Sauda report → real .xlsx file (no extra library).
 * Uses the same rows as the PDF (buildPendingSaudaRows), so both always match:
 * same bands, depot sections, subtotals, blank row and Grand Total colours.
 * The workbook is written as plain SpreadsheetML parts packed into a ZIP (stored).
 */

import {
  buildPendingSaudaRows, bodyFillOf, COL_WIDTHS, COMPANY_TITLE, HEAD_FILL, HEADERS, LEFT_COLS,
  type PendingSaudaCell, type PendingSaudaReport, type RGB,
} from "@/lib/pending-sauda-pdf"

// ── Minimal ZIP (store, no compression) ─────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (data: Uint8Array) => {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder()
  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()

  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0

  for (const f of files) {
    const name = enc.encode(f.name)
    const crc = crc32(f.data)
    const size = f.data.length

    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)        // version needed
    local.setUint16(6, 0x0800, true)    // UTF-8 names
    local.setUint16(8, 0, true)         // method: store
    local.setUint16(10, dosTime, true)
    local.setUint16(12, dosDate, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, size, true)
    local.setUint32(22, size, true)
    local.setUint16(26, name.length, true)
    local.setUint16(28, 0, true)
    chunks.push(new Uint8Array(local.buffer), name, f.data)

    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true)
    cen.setUint16(4, 20, true)          // version made by
    cen.setUint16(6, 20, true)          // version needed
    cen.setUint16(8, 0x0800, true)
    cen.setUint16(10, 0, true)
    cen.setUint16(12, dosTime, true)
    cen.setUint16(14, dosDate, true)
    cen.setUint32(16, crc, true)
    cen.setUint32(20, size, true)
    cen.setUint32(24, size, true)
    cen.setUint16(28, name.length, true)
    cen.setUint16(30, 0, true)
    cen.setUint16(32, 0, true)
    cen.setUint16(34, 0, true)
    cen.setUint16(36, 0, true)
    cen.setUint32(38, 0, true)
    cen.setUint32(42, offset, true)
    central.push(new Uint8Array(cen.buffer), name)

    offset += 30 + name.length + size
  }

  const cenSize = central.reduce((s, c) => s + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, cenSize, true)
  end.setUint32(16, offset, true)

  const all = [...chunks, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0))
  let p = 0
  for (const c of all) { out.set(c, p); p += c.length }
  return out
}

// ── Styles registry ─────────────────────────────────────────────────────────
type HAlign = "left" | "center" | "right"
interface CellStyle { font: number; fill: RGB | null; halign: HAlign; numFmt: number }
// fonts: 0 normal, 1 bold, 2 bold title, 3 bold subtitle
const FONTS = [
  `<font><sz val="9"/><name val="Calibri"/></font>`,
  `<font><b/><sz val="9"/><name val="Calibri"/></font>`,
  `<font><b/><sz val="14"/><name val="Calibri"/></font>`,
  `<font><b/><sz val="11"/><name val="Calibri"/></font>`,
]
const NUM_INT = 3      // built-in "#,##0"
const NUM_DEC = 4      // built-in "#,##0.00"
const hex = (c: RGB) => "FF" + c.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()

function makeStyles() {
  const fills: string[] = []         // custom fills (ids start at 2)
  const fillIndex = new Map<string, number>()
  const xfs: string[] = []
  const xfIndex = new Map<string, number>()

  const fillId = (c: RGB | null) => {
    if (!c) return 0
    const k = hex(c)
    if (!fillIndex.has(k)) {
      fillIndex.set(k, 2 + fills.length)
      fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${k}"/><bgColor indexed="64"/></patternFill></fill>`)
    }
    return fillIndex.get(k)!
  }
  const styleId = (s: CellStyle) => {
    const k = `${s.font}|${s.fill ? hex(s.fill) : "-"}|${s.halign}|${s.numFmt}`
    if (!xfIndex.has(k)) {
      xfIndex.set(k, xfs.length + 1)   // xf 0 is the default
      xfs.push(
        `<xf numFmtId="${s.numFmt}" fontId="${s.font}" fillId="${fillId(s.fill)}" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">` +
        `<alignment horizontal="${s.halign}" vertical="center" wrapText="1"/></xf>`
      )
    }
    return xfIndex.get(k)!
  }
  const xml = () =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="${FONTS.length}">${FONTS.join("")}</fonts>` +
    `<fills count="${2 + fills.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.join("")}</fills>` +
    `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right>` +
    `<top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xfs.join("")}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  return { styleId, xml }
}

// ── Sheet helpers ───────────────────────────────────────────────────────────
const colName = (i: number) => {
  let s = ""
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
   .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")

// "1,23,456.5" → 123456.5 so Excel can total it; anything else stays text
const asNumber = (s: string): number | null => {
  if (!/^-?[\d,]+(\.\d+)?$/.test(s)) return null
  const n = Number(s.replace(/,/g, ""))
  return Number.isFinite(n) ? n : null
}
// Only quantity / rate / total columns become numbers (DO No., Sauda No., dates stay text)
const NUMERIC_COLS = [5, 6, 7, 8, 9, 10, 11]

// ── Main entry ──────────────────────────────────────────────────────────────
export function generatePendingSaudaExcel(
  report: PendingSaudaReport,
  depotName?: string,
  emptyDepots: string[] = [],
  extra: { uptoDate?: string; fromDate?: string } = {},
) {
  const { body, rowTypes, subtitle, fileBase } = buildPendingSaudaRows(report, { depotName, emptyDepots, uptoDate: extra.uptoDate, fromDate: extra.fromDate })
  const styles = makeStyles()
  const rowsXml: string[] = []
  const merges: string[] = []
  const NCOLS = HEADERS.length

  // Writes one sheet row from PDF-style cells (strings or {content, colSpan})
  const writeRow = (
    r: number,
    cells: PendingSaudaCell[],
    styleFor: (ci: number, cell: PendingSaudaCell) => CellStyle,
    height?: number,
  ) => {
    const out: string[] = []
    let ci = 0
    for (const cell of cells) {
      if (ci >= NCOLS) break
      const span = typeof cell === "string" ? 1 : Math.max(1, cell.colSpan || 1)
      const text = typeof cell === "string" ? cell : cell.content
      const st = styleFor(ci, cell)
      const ref = `${colName(ci)}${r}`
      const num = NUMERIC_COLS.includes(ci) && span === 1 ? asNumber(text) : null
      if (num !== null) {
        const s = styles.styleId({ ...st, numFmt: Number.isInteger(num) ? NUM_INT : NUM_DEC })
        out.push(`<c r="${ref}" s="${s}"><v>${num}</v></c>`)
      } else if (text) {
        out.push(`<c r="${ref}" s="${styles.styleId(st)}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`)
      } else {
        out.push(`<c r="${ref}" s="${styles.styleId(st)}"/>`)
      }
      // Cells covered by a merge still carry the style so borders/fill show
      for (let k = 1; k < span && ci + k < NCOLS; k++) {
        out.push(`<c r="${colName(ci + k)}${r}" s="${styles.styleId(st)}"/>`)
      }
      if (span > 1) merges.push(`${ref}:${colName(Math.min(ci + span, NCOLS) - 1)}${r}`)
      ci += span
    }
    const ht = height ? ` ht="${height}" customHeight="1"` : ""
    rowsXml.push(`<row r="${r}"${ht}>${out.join("")}</row>`)
  }

  const plain = (font: number, fill: RGB | null, halign: HAlign = "center"): CellStyle => ({ font, fill, halign, numFmt: 0 })

  // Title, subtitle, column headers
  writeRow(1, [{ content: COMPANY_TITLE, colSpan: NCOLS }], () => plain(2, null), 22)
  writeRow(2, [{ content: subtitle, colSpan: NCOLS }], () => plain(3, null), 18)
  writeRow(3, HEADERS, (ci) => plain(1, HEAD_FILL[ci] || null), 30)

  // Body — same fills / bold / alignment as the PDF
  body.forEach((cells, i) => {
    const type = rowTypes[i]
    writeRow(4 + i, cells, (ci, cell) => {
      const fill = bodyFillOf(type, ci)
      if (type === "data") return plain(0, fill, LEFT_COLS.includes(ci) ? "left" : "center")
      if (type === "blank") return plain(0, null)
      const h = typeof cell === "string" ? undefined : cell.styles?.halign
      return plain(1, fill, h || "center")
    })
  })

  // Column widths (PDF mm → Excel character units). Number columns get room for
  // full KG totals like "1,50,401.08" so Excel never shows "###".
  const cols = COL_WIDTHS.map((mm, i) => {
    const w = Math.max(NUMERIC_COLS.includes(i) ? 12 : 6, Math.round(mm * 0.62 * 10) / 10)
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
  }).join("")
  const lastRow = 3 + body.length

  const sheet =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<dimension ref="A1:${colName(NCOLS - 1)}${lastRow}"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${cols}</cols>` +
    `<sheetData>${rowsXml.join("")}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "") +
    `<pageMargins left="0.25" right="0.25" top="0.3" bottom="0.3" header="0.2" footer="0.2"/>` +
    `<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    `</worksheet>`

  const workbook =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Pending Sauda" sheetId="1" r:id="rId1"/></sheets>` +
    `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'Pending Sauda'!$1:$3</definedName></definedNames>` +
    `</workbook>`

  const enc = new TextEncoder()
  const files = [
    {
      name: "[Content_Types].xml",
      text:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        `</Types>`,
    },
    {
      name: "_rels/.rels",
      text:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    },
    { name: "xl/workbook.xml", text: workbook },
    {
      name: "xl/_rels/workbook.xml.rels",
      text:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", text: sheet },
    { name: "xl/styles.xml", text: styles.xml() },   // after the sheet, so every style is registered
  ]

  const zip = zipStore(files.map((f) => ({ name: f.name, data: enc.encode(f.text) })))
  const blob = new Blob([zip as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${fileBase}.xlsx`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
