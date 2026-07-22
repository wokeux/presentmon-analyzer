import type { AnalyzedGroup, Cell, CaptureRecord, GroupAnalysis, MetricSummary, SeriesPoint, TimingStats } from './types'

const aliases: Record<string, string> = {
  application: 'application', app: 'application', processname: 'application',
  processid: 'processId', pid: 'processId',
  swapchainaddress: 'swapChain', swapchain: 'swapChain',
  frametime: 'frameTime', presentedframetime: 'frameTime',
  msbetweenpresents: 'frameTime', msbetweenpresent: 'frameTime',
  msbetweendisplaychange: 'displayFrameTime', displayedframetime: 'displayFrameTime',
  displayedtime: 'displayedTime',
  cpustarttime: 'startTime', cpustartqpctime: 'startTime', cpustartdatetime: 'startTime',
  timeinseconds: 'startTime', presentstarttime: 'startTime',
  frametype: 'frameType', presentmode: 'presentMode', presentruntime: 'runtime',
  syncinterval: 'syncInterval', allowstearing: 'allowsTearing',
}

const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const numberValue = (value: unknown): number | undefined => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const raw = String(value).trim()
  if (!raw || /^(na|n\/a|null|none|undefined|-)$/i.test(raw)) return undefined
  const parsed = Number(raw.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : undefined
}

const percentiles = (values: number[]) => {
  if (!values.length) return {}
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]
  return { min: sorted[0], median: at(0.5), p95: at(0.95), p99: at(0.99), p999: at(0.999), max: sorted[sorted.length - 1] }
}

const distribution = (values: string[]) => {
  const counts = new Map<string, number>()
  values.forEach((value) => {
    const label = value.trim() || 'Unavailable'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  })
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count, percentage: (count / Math.max(1, values.length)) * 100 }))
}

const timingStats = (values: number[]): TimingStats => {
  const valid = values.filter((value) => Number.isFinite(value) && value > 0)
  if (!valid.length) return { validFrames: 0, missingFrames: values.length }
  const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length
  const fps = valid.map((value) => 1000 / value)
  const low = (fraction: number) => {
    const count = Math.max(1, Math.ceil(valid.length * fraction))
    return fps.slice().sort((a, b) => a - b).slice(0, count).reduce((sum, value) => sum + value, 0) / count
  }
  const deviation = Math.sqrt(valid.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / valid.length)
  const threshold = mean * 2.5
  const summary = percentiles(valid)
  return {
    averageFps: 1000 / mean,
    averageFrameTime: mean,
    low1: low(0.01), low01: low(0.001),
    minFrameTime: summary.min, maxFrameTime: summary.max, medianFrameTime: summary.median,
    p95FrameTime: summary.p95, p99FrameTime: summary.p99, p999FrameTime: summary.p999,
    standardDeviation: deviation, validFrames: valid.length, missingFrames: values.length - valid.length,
    stutterThreshold: threshold, stutterPercent: (valid.filter((value) => value > threshold).length / valid.length) * 100,
  }
}

const unitFor = (header: string) => {
  const key = clean(header)
  if (/temperature|frequency|power|voltage|utilization|percent|bandwidth|size/.test(key)) return key.includes('temperature') ? '°C' : undefined
  if (/latency|busy|wait|time|duration|between|until|present/.test(key)) return 'ms'
  return undefined
}

const getIndexMap = (headers: string[]) => {
  const result: Record<string, number> = {}
  headers.forEach((header, index) => { result[aliases[clean(header)] ?? clean(header)] ??= index })
  return result
}

const cells = (rows: Cell[][], index: number | undefined) => rows.map((row) => index === undefined ? '' : row[index] ?? '')

const buildSeries = (values: number[], startValues: Array<number | undefined>, threshold?: number): SeriesPoint[] => {
  let elapsed = 0
  return values.map((value, index) => {
    const explicit = startValues[index]
    const time = explicit !== undefined ? explicit : elapsed
    elapsed = time + (Number.isFinite(value) && value > 0 ? value / 1000 : 0)
    return { time, value, stutter: threshold !== undefined && value > threshold }
  }).filter((point) => Number.isFinite(point.value) && point.value > 0)
}

const buildMetrics = (headers: string[], rows: Cell[][]): MetricSummary[] => headers.map((name, index) => {
  const values = rows.map((row) => row[index] ?? '')
  const numeric = values.map(numberValue).filter((value): value is number => value !== undefined)
  const isNumeric = numeric.length >= Math.max(3, Math.floor(values.length * 0.4))
  if (!isNumeric) return { name, kind: 'categorical', validCount: values.filter(Boolean).length, missingCount: values.filter((value) => !value.trim()).length, values: distribution(values) }
  const summary = percentiles(numeric)
  return { name, kind: 'numeric', unit: unitFor(name), validCount: numeric.length, missingCount: values.length - numeric.length, min: summary.min, mean: numeric.reduce((sum, value) => sum + value, 0) / numeric.length, median: summary.median, p95: summary.p95, p99: summary.p99, max: summary.max }
})

const groupRows = (headers: string[], rows: Cell[][]) => {
  const index = getIndexMap(headers)
  const groups = new Map<string, Cell[][]>()
  rows.forEach((row) => {
    const app = index.application === undefined ? 'Unknown application' : row[index.application] || 'Unknown application'
    const process = index.processId === undefined ? '—' : row[index.processId] || '—'
    const swap = index.swapChain === undefined ? '—' : row[index.swapChain] || '—'
    const key = `${app}::${process}::${swap}`
    groups.set(key, [...(groups.get(key) ?? []), row])
  })
  return { index, groups }
}

const analyzeGroup = (headers: string[], rows: Cell[][], index: Record<string, number>): GroupAnalysis => {
  const appIndex = index.frameTime
  const displayIndex = index.displayFrameTime ?? index.displayedTime
  const startIndex = index.startTime
  const frameTypeValues = cells(rows, index.frameType)
  const isGenerated = (value: string) => /generated|interpolated|reprojected|synthetic/i.test(value)
  const appValues = rows.map((row, rowIndex) => isGenerated(frameTypeValues[rowIndex]) ? undefined : numberValue(appIndex === undefined ? '' : row[appIndex]))
  const displayValues = rows.map((row) => numberValue(displayIndex === undefined ? '' : row[displayIndex]))
  const appNumbers = appValues.map((value) => value ?? NaN)
  const displayNumbers = displayValues.map((value) => value ?? NaN)
  const app = timingStats(appNumbers)
  const displayRaw = displayNumbers.filter(Number.isFinite)
  const display = displayRaw.length ? timingStats(displayNumbers) : undefined
  const starts = cells(rows, startIndex).map(numberValue)
  const appSeries = buildSeries(appNumbers, starts, app.stutterThreshold)
  const displaySeries = display ? buildSeries(displayNumbers, starts, display.stutterThreshold) : []
  const rowTimes = appNumbers.filter((value) => Number.isFinite(value) && value > 0)
  const duration = rowTimes.reduce((sum, value) => sum + value, 0) / 1000
  const presentModes = distribution(cells(rows, index.presentMode))
  const runtimes = distribution(cells(rows, index.runtime))
  const frameTypes = distribution(frameTypeValues)
  const displayedRows = displayRaw.length
  const droppedRows = rows.filter((row) => index.displayedTime !== undefined && /^(na|n\/a|)$/i.test(row[index.displayedTime] ?? '')).length
  const identity = {
    appName: index.application === undefined ? undefined : rows[0]?.[index.application],
    processId: index.processId === undefined ? undefined : rows[0]?.[index.processId],
    swapChain: index.swapChain === undefined ? undefined : rows[0]?.[index.swapChain],
  }
  return { headers, rows, rowCount: rows.length, duration, app, display, appSeries, displaySeries, metrics: buildMetrics(headers, rows), presentModes, runtimes, frameTypes, ...identity, generatedFrames: frameTypes.filter((entry) => isGenerated(entry.label)).reduce((sum, entry) => sum + entry.count, 0), displayedRows, droppedRows }
}

export const analyzeRows = (id: string, fileName: string, fileSize: number, headers: string[], rows: Cell[][]): CaptureRecord => {
  const grouped = groupRows(headers, rows)
  const groups: AnalyzedGroup[] = [...grouped.groups.entries()].map(([key, group]) => {
    const analysis = analyzeGroup(headers, group, grouped.index)
    const label = [analysis.appName, analysis.processId && `PID ${analysis.processId}`, analysis.swapChain && analysis.swapChain !== '—' && `Swap ${analysis.swapChain}`].filter(Boolean).join(' · ') || 'Capture'
    return { key, label, analysis }
  }).sort((a, b) => b.analysis.app.validFrames - a.analysis.app.validFrames)
  if (!groups.length || groups.every((group) => group.analysis.app.validFrames === 0)) throw new Error('No usable frame-time column was found. Upload a frame-level PresentMon CSV, not a summary stats CSV.')
  return { id, fileName, fileSize, headers, groups }
}

export const formatBytes = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
