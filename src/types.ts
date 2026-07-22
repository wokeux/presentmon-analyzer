export type Cell = string

export type MetricSummary = {
  name: string
  kind: 'numeric' | 'categorical'
  unit?: string
  validCount: number
  missingCount: number
  min?: number
  mean?: number
  median?: number
  p95?: number
  p99?: number
  max?: number
  values?: Array<{ label: string; count: number; percentage: number }>
}

export type SeriesPoint = { time: number; value: number; stutter: boolean }

export type TimingStats = {
  averageFps?: number
  averageFrameTime?: number
  low1?: number
  low01?: number
  minFrameTime?: number
  maxFrameTime?: number
  medianFrameTime?: number
  p95FrameTime?: number
  p99FrameTime?: number
  p999FrameTime?: number
  standardDeviation?: number
  validFrames: number
  missingFrames: number
  stutterThreshold?: number
  stutterPercent?: number
}

export type GroupAnalysis = {
  headers: string[]
  rows: Cell[][]
  rowCount: number
  duration?: number
  app: TimingStats
  display?: TimingStats
  appSeries: SeriesPoint[]
  displaySeries: SeriesPoint[]
  metrics: MetricSummary[]
  presentModes: Array<{ label: string; count: number; percentage: number }>
  runtimes: Array<{ label: string; count: number; percentage: number }>
  frameTypes: Array<{ label: string; count: number; percentage: number }>
  appName?: string
  processId?: string
  swapChain?: string
  generatedFrames: number
  displayedRows: number
  droppedRows: number
}

export type AnalyzedGroup = { key: string; label: string; analysis: GroupAnalysis }

export type CaptureRecord = {
  id: string
  fileName: string
  fileSize: number
  headers: string[]
  groups: AnalyzedGroup[]
}
