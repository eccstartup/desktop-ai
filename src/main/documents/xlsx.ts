import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'
import type {
  DocumentBlock,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentReadOptions
} from '../../shared/documents'
import {
  MAX_BLOCKS,
  atomicWrite,
  errorMessage,
  extensionOf,
  requireRegularFile,
  stemOf
} from './util'

type Cell = ExcelJS.Cell
type Worksheet = ExcelJS.Worksheet

function cellDisplay(cell: Cell): string {
  const value = cell.value
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') {
    const obj = value as unknown as Record<string, unknown>
    if (Array.isArray(obj['richText'])) {
      return (obj['richText'] as Array<{ text?: string }>).map((part) => part.text ?? '').join('')
    }
    if ('formula' in obj || 'sharedFormula' in obj) {
      const result = obj['result']
      if (result !== undefined && result !== null) return cellDisplay({ value: result } as Cell)
      return `=${String(obj['formula'] ?? obj['sharedFormula'] ?? '')}`
    }
    if ('text' in obj) return String(obj['text'] ?? '')
    if ('error' in obj) return String(obj['error'] ?? '#ERROR')
  }
  return cell.text ?? ''
}

function colNumber(letters: string): number {
  let value = 0
  for (const ch of letters.toUpperCase()) value = value * 26 + (ch.charCodeAt(0) - 64)
  return value
}

function colLetters(value: number): string {
  let n = Math.max(1, value)
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

interface A1Range {
  top: number
  left: number
  bottom: number
  right: number
}

function parseRange(raw: string | undefined): A1Range | null {
  if (!raw?.trim()) return null
  const match = raw.trim().match(/^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/)
  if (!match) throw new Error(`区域格式不对：${raw}（示例 A1:C20）`)
  const top = Number(match[2])
  const left = colNumber(match[1]!)
  const bottom = Number(match[4])
  const right = colNumber(match[3]!)
  if (top < 1 || left < 1 || bottom < top || right < left) throw new Error(`区域范围无效：${raw}`)
  return { top, left, bottom, right }
}

function findSheet(workbook: ExcelJS.Workbook, name: string | undefined): Worksheet {
  if (name) {
    const found = workbook.worksheets.find((sheet) => sheet.name === name)
    if (!found) throw new Error(`找不到工作表「${name}」；可用：${workbook.worksheets.map((s) => s.name).join('、')}`)
    return found
  }
  const first = workbook.worksheets[0]
  if (!first) throw new Error('工作簿没有工作表')
  return first
}

function gridBlock(
  worksheet: Worksheet,
  range: A1Range,
  maxBlocks: number
): DocumentBlock | null {
  const rows: string[][] = []
  const width = range.right - range.left + 1
  const header = ['', ...Array.from({ length: width }, (_, index) => colLetters(range.left + index))]
  rows.push(header)
  for (let rowNumber = range.top; rowNumber <= range.bottom && rows.length < maxBlocks; rowNumber++) {
    const row = worksheet.getRow(rowNumber)
    const cells: string[] = [String(rowNumber)]
    for (let column = range.left; column <= range.right; column++) {
      cells.push(cellDisplay(row.getCell(column)))
    }
    rows.push(cells)
  }
  if (rows.length <= 1) return null
  return { type: 'table', rows, header: true }
}

function usedRange(worksheet: Worksheet): A1Range {
  const rowCount = Math.max(1, worksheet.actualRowCount || worksheet.rowCount || 1)
  const columnCount = Math.max(1, worksheet.actualColumnCount || worksheet.columnCount || 1)
  return { top: 1, left: 1, bottom: rowCount, right: columnCount }
}

/** 行数 / 列数上限只影响一次读取的结构；编辑仍按原始工作簿保存。 */
function clipRange(range: A1Range, maxRows: number, maxColumns: number): A1Range {
  return {
    top: range.top,
    left: range.left,
    bottom: Math.min(range.bottom, range.top + maxRows - 1),
    right: Math.min(range.right, range.left + maxColumns - 1)
  }
}

export async function readXlsxFile(
  filePath: string,
  opts: DocumentReadOptions = {}
): Promise<{
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  text: string
  title?: string
  metadata: Record<string, string | number | boolean>
  truncated: boolean
  warning?: string
}> {
  requireRegularFile(filePath)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(filePath)
  const requestedRange = parseRange(opts.range)
  if (requestedRange && !opts.sheet) throw new Error('指定 range 时必须同时指定 sheet')
  const selected = opts.sheet
    ? [findSheet(workbook, opts.sheet)]
    : workbook.worksheets.slice(0, 20)
  if (opts.sheet && !workbook.worksheets.some((sheet) => sheet.name === opts.sheet)) {
    findSheet(workbook, opts.sheet)
  }
  const pages: DocumentPage[] = []
  const outline: DocumentOutlineItem[] = []
  let truncated = false
  let blockBudget = Math.max(20, Math.min(MAX_BLOCKS, opts.maxBlocks ?? MAX_BLOCKS))
  for (let index = 0; index < selected.length; index++) {
    const sheet = selected[index]!
    const original = requestedRange ?? usedRange(sheet)
    const range = clipRange(original, 300, 60)
    if (range.bottom < original.bottom || range.right < original.right) truncated = true
    const blocks: DocumentBlock[] = [
      {
        type: 'paragraph',
        text: `工作表「${sheet.name}」 · 已用区域 ${colLetters(original.left)}${original.top}:${colLetters(original.right)}${original.bottom}`
      }
    ]
    const grid = gridBlock(sheet, range, Math.max(2, blockBudget - blocks.length))
    if (grid) {
      blocks.push(grid)
      blockBudget--
    } else blocks.push({ type: 'paragraph', text: '（空工作表）' })
    const page: DocumentPage = {
      index: pages.length + 1,
      label: sheet.name,
      kind: 'sheet',
      blocks
    }
    pages.push(page)
    outline.push({ title: sheet.name, level: 1, page: page.index })
    if (pages.length >= 20) {
      truncated = workbook.worksheets.length > pages.length
      break
    }
  }
  const title = workbook.title?.trim() || stemOf(filePath)
  const text = pages
    .flatMap((page) => [
      `[工作表 ${page.label}]`,
      ...page.blocks.map((block) => {
        if (block.type === 'table') return block.rows.map((row) => row.join(' | ')).join('\n')
        if (block.type === 'paragraph' || block.type === 'heading' || block.type === 'quote' || block.type === 'note') return block.text
        return ''
      })
    ])
    .filter(Boolean)
    .join('\n\n')
  return {
    pages,
    outline,
    text,
    title,
    metadata: {
      sheets: workbook.worksheets.length,
      selectedSheets: pages.length,
      ...(workbook.creator ? { creator: String(workbook.creator) } : {}),
      ...(workbook.lastModifiedBy ? { lastModifiedBy: String(workbook.lastModifiedBy) } : {})
    },
    truncated,
    ...(truncated ? { warning: '工作簿较大，只读取了部分工作表 / 行列；可用 sheet 与 range 精确读取' } : {})
  }
}

function editableValue(value: unknown): ExcelJS.CellValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.startsWith('=') && value.length > 1) {
    return { formula: value.slice(1) }
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  throw new Error('单元格只接受字符串、数字、布尔值、null 或以 = 开头的公式')
}

export async function editXlsx(
  req: DocumentEditRequest,
  ctx: { beforeWrite?: (target: string, operation: string) => void } = {}
): Promise<DocumentEditResult> {
  try {
    const target = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : req.path
    if (path.resolve(target) !== path.resolve(req.path) && extensionOf(target) !== '.xlsx') {
      throw new Error('编辑 XLSX 时输出文件必须是 .xlsx')
    }
    requireRegularFile(req.path)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(req.path)
    const operation = req.operation
    let changed = 0
    let message = ''
    if (operation === 'set_cells') {
      const worksheet = findSheet(workbook, typeof req.sheet === 'string' ? req.sheet : undefined)
      if (Array.isArray(req.values)) {
        const range = parseRange(typeof req.range === 'string' ? req.range : undefined)
        if (!range) throw new Error('批量写入需要 range（例如 A1:B2）')
        const values = req.values as unknown[][]
        if (
          values.length !== range.bottom - range.top + 1 ||
          values.some((row) => !Array.isArray(row) || row.length !== range.right - range.left + 1)
        ) {
          throw new Error('values 的行列数必须和 range 完全一致')
        }
        values.forEach((row, rowIndex) => {
          row.forEach((value, columnIndex) => {
            worksheet.getCell(range.top + rowIndex, range.left + columnIndex).value = editableValue(value)
            changed++
          })
        })
      } else if (Array.isArray(req.cells)) {
        for (const raw of req.cells as Array<Record<string, unknown>>) {
          const address = String(raw['cell'] ?? raw['address'] ?? '').trim()
          if (!/^[A-Za-z]{1,4}\d+$/.test(address)) throw new Error(`无效的单元格地址：${address}`)
          worksheet.getCell(address.toUpperCase()).value = editableValue(raw['value'])
          changed++
        }
      } else {
        throw new Error('set_cells 需要 cells 或 range + values')
      }
      message = `已写入 ${changed} 个单元格`
    } else if (operation === 'add_sheet') {
      const name = typeof req.name === 'string' ? req.name.trim() : ''
      if (!name) throw new Error('add_sheet 需要 name')
      if (workbook.worksheets.some((sheet) => sheet.name === name)) throw new Error(`工作表已存在：${name}`)
      workbook.addWorksheet(name)
      changed = 1
      message = `已添加工作表「${name}」`
    } else if (operation === 'rename_sheet') {
      const worksheet = findSheet(workbook, typeof req.sheet === 'string' ? req.sheet : undefined)
      const name = typeof req.new_name === 'string' ? req.new_name.trim() : ''
      if (!name) throw new Error('rename_sheet 需要 new_name')
      if (workbook.worksheets.some((sheet) => sheet !== worksheet && sheet.name === name)) {
        throw new Error(`工作表已存在：${name}`)
      }
      const old = worksheet.name
      worksheet.name = name
      changed = 1
      message = `已把工作表「${old}」改名为「${name}」`
    } else if (operation === 'delete_sheet') {
      const worksheet = findSheet(workbook, typeof req.sheet === 'string' ? req.sheet : undefined)
      if (workbook.worksheets.length <= 1) throw new Error('不能删除最后一个工作表')
      const name = worksheet.name
      workbook.removeWorksheet(worksheet.id)
      changed = 1
      message = `已删除工作表「${name}」`
    } else {
      throw new Error(`XLSX 不支持操作 ${operation}`)
    }
    if (!changed) return { ok: true, path: target, changed: 0, message: '没有修改任何内容' }
    ctx.beforeWrite?.(target, operation)
    const buffer = await workbook.xlsx.writeBuffer()
    atomicWrite(target, Buffer.from(buffer))
    return { ok: true, path: target, changed, message }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

export async function createXlsxFile(req: DocumentCreateRequest): Promise<DocumentEditResult> {
  try {
    const target = path.resolve(req.path)
    if (fs.existsSync(target)) throw new Error(`文件已存在：${target}`)
    const workbook = new ExcelJS.Workbook()
    workbook.creator = '知了'
    if (req.title) workbook.title = req.title
    const sheets = req.sheets?.length ? req.sheets : [{ name: 'Sheet1', rows: [] as unknown[][] }]
    const names = new Set<string>()
    for (let index = 0; index < sheets.length; index++) {
      const input = sheets[index]!
      let name = (input.name ?? `Sheet${index + 1}`).trim() || `Sheet${index + 1}`
      while (names.has(name)) name = `${name}_${index + 1}`
      names.add(name)
      const worksheet = workbook.addWorksheet(name)
      for (const row of input.rows ?? []) {
        if (!Array.isArray(row)) continue
        worksheet.addRow(row.map((value) => editableValue(value)))
      }
    }
    const buffer = await workbook.xlsx.writeBuffer()
    atomicWrite(target, Buffer.from(buffer))
    return { ok: true, path: target, message: `已创建 ${path.basename(target)}（${sheets.length} 个工作表）` }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
