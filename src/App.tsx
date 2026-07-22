import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { analyzeRows, formatBytes } from './analysis'
import type { CaptureRecord, GroupAnalysis, MetricSummary, SeriesPoint } from './types'
import './styles.css'

type View = 'overview' | 'capture' | 'compare'

const idFor = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`
const formatNumber = (value: number | undefined, digits = 1) => value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits)
const formatDuration = (seconds: number | undefined) => seconds === undefined ? '—' : seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.floor(seconds / 60)}m ${(seconds % 60).toFixed(0)}s`
const titleCase = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')

function UploadIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14.5v3A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-3" /></svg>
}

function Chart({ appSeries, displaySeries, mode }: { appSeries: SeriesPoint[]; displaySeries: SeriesPoint[]; mode: 'frame' | 'fps' | 'distribution' }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const app = appSeries.filter((point) => Number.isFinite(point.value))
    const display = displaySeries.filter((point) => Number.isFinite(point.value))
    const toValues = (series: SeriesPoint[]) => series.map((point) => mode === 'fps' ? 1000 / point.value : point.value)
    const pointCount = Math.max(app.length, display.length)
    const x = Array.from({ length: pointCount }, (_, index) => (app[index] ?? display[index])?.time ?? index / 60)
    const appValues = toValues(app)
    const displayValues = toValues(display)
    while (appValues.length < pointCount) appValues.push(NaN)
    while (displayValues.length < pointCount) displayValues.push(NaN)
    const series: uPlot.Series[] = [{}, { label: mode === 'frame' ? 'App frame time' : 'App FPS', stroke: '#f4f4f5', width: 1.5 }, ...(display.length ? [{ label: mode === 'frame' ? 'Display frame time' : 'Display FPS', stroke: '#7d7d82', width: 1, dash: [5, 4] }] : [])]
    const plot = new uPlot({
      width: Math.max(520, ref.current.clientWidth), height: 290,
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: true }, y: { auto: true } },
      axes: [{ stroke: '#67676d', grid: { stroke: '#252528', width: 1 }, ticks: { stroke: '#252528' }, font: '11px ui-monospace, monospace', values: (_u, values) => values.map((value) => `${value.toFixed(1)}s`) }, { stroke: '#67676d', grid: { stroke: '#252528', width: 1 }, ticks: { stroke: '#252528' }, font: '11px ui-monospace, monospace', values: (_u, values) => values.map((value) => mode === 'fps' ? `${value.toFixed(0)} fps` : `${value.toFixed(1)} ms`) }],
      series,
      legend: { show: true, live: false },
    }, [x, appValues, ...(display.length ? [displayValues] : [])], ref.current)
    return () => plot.destroy()
  }, [appSeries, displaySeries, mode])
  return <div className="chart-wrap"><div className="chart" ref={ref} />{!appSeries.length && !displaySeries.length && <div className="chart-empty">No usable timing series available.</div>}</div>
}

function MetricCard({ label, value, unit, note, quiet = false }: { label: string; value: string; unit?: string; note?: string; quiet?: boolean }) {
  return <div className={`metric-card ${quiet ? 'quiet' : ''}`}><div className="metric-label">{label}</div><div className="metric-value">{value}{unit && <span>{unit}</span>}</div>{note && <div className="metric-note">{note}</div>}</div>
}

function Distribution({ title, items }: { title: string; items: Array<{ label: string; count: number; percentage: number }> }) {
  if (!items.length || (items.length === 1 && items[0].label === 'Unavailable')) return <div className="data-block"><div className="block-heading">{title}</div><div className="muted">Unavailable in this capture</div></div>
  return <div className="data-block"><div className="block-heading">{title}</div><div className="distribution-list">{items.slice(0, 8).map((item) => <div className="distribution-row" key={item.label}><div className="distribution-copy"><span>{item.label}</span><span>{item.percentage.toFixed(1)}%</span></div><div className="bar"><i style={{ width: `${item.percentage}%` }} /></div></div>)}</div></div>
}

function MetricTable({ metrics }: { metrics: MetricSummary[] }) {
  const [query, setQuery] = useState('')
  const filtered = metrics.filter((metric) => metric.name.toLowerCase().includes(query.toLowerCase()))
  return <div className="data-block metric-table-block"><div className="block-heading row-heading"><span>All metrics</span><input aria-label="Filter metrics" placeholder="Filter columns" value={query} onChange={(event) => setQuery(event.target.value)} /></div><div className="metric-table"><div className="metric-row metric-header"><span>Column</span><span>Type</span><span>Mean</span><span>P95</span><span>Min / max</span></div>{filtered.map((metric) => <div className="metric-row" key={metric.name}><span className="metric-name">{metric.name}</span><span className="metric-type">{metric.kind}{metric.unit ? ` · ${metric.unit}` : ''}</span>{metric.kind === 'numeric' ? <><span>{formatNumber(metric.mean)}</span><span>{formatNumber(metric.p95)}</span><span>{formatNumber(metric.min)} / {formatNumber(metric.max)}</span></> : <><span>{metric.validCount} values</span><span>—</span><span>{metric.values?.slice(0, 2).map((value) => value.label).join(', ') || '—'}</span></>}</div>)}</div></div>
}

function RawTable({ analysis }: { analysis: GroupAnalysis }) {
  const [query, setQuery] = useState('')
  const [column, setColumn] = useState(analysis.headers[0] ?? '')
  const [scrollTop, setScrollTop] = useState(0)
  const index = Math.max(0, analysis.headers.indexOf(column))
  const filtered = analysis.rows.filter((row) => !query || (row[index] ?? '').toLowerCase().includes(query.toLowerCase()))
  const rowHeight = 34
  const viewportRows = 13
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - 5)
  const visibleRows = filtered.slice(first, first + viewportRows + 10)
  const bottomSpacer = Math.max(0, filtered.length - first - visibleRows.length) * rowHeight
  return <div className="data-block raw-table-block"><div className="block-heading row-heading"><span>Raw frames <em>{filtered.length.toLocaleString()} matching rows</em></span><div className="table-tools"><select value={column} onChange={(event) => { setColumn(event.target.value); setScrollTop(0) }} aria-label="Filter raw data column">{analysis.headers.map((header) => <option key={header}>{header}</option>)}</select><input aria-label="Filter raw frames" placeholder="Search values" value={query} onChange={(event) => { setQuery(event.target.value); setScrollTop(0) }} /></div></div><div className="raw-table-scroll" onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}><table><thead><tr>{analysis.headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{first > 0 && <tr aria-hidden="true"><td colSpan={analysis.headers.length} style={{ height: first * rowHeight, padding: 0, border: 0 }} /></tr>}{visibleRows.map((row, rowIndex) => <tr key={`${first + rowIndex}-${row[0]}`}>{analysis.headers.map((header, cellIndex) => <td key={header}>{row[cellIndex] || '—'}</td>)}</tr>)}{bottomSpacer > 0 && <tr aria-hidden="true"><td colSpan={analysis.headers.length} style={{ height: bottomSpacer, padding: 0, border: 0 }} /></tr>}</tbody></table></div></div>
}

function CaptureView({ capture, group, onGroupChange }: { capture: CaptureRecord; group: GroupAnalysis; onGroupChange: (key: string) => void }) {
  const [chartMode, setChartMode] = useState<'frame' | 'fps' | 'distribution'>('frame')
  const app = group.app
  const display = group.display
  return <main className="content"><div className="capture-heading"><div><div className="eyebrow">Capture analysis</div><h1>{group.appName || capture.fileName}</h1><p className="subline">{capture.fileName} <span>·</span> {formatBytes(capture.fileSize)} <span>·</span> {formatDuration(group.duration)} <span>·</span> {group.rowCount.toLocaleString()} rows</p></div>{capture.groups.length > 1 && <label className="group-picker">Source group<select value={capture.groups.find((entry) => entry.analysis === group)?.key ?? capture.groups[0].key} onChange={(event) => onGroupChange(event.target.value)}>{capture.groups.map((entry) => <option value={entry.key} key={entry.key}>{entry.label} · {entry.analysis.rowCount.toLocaleString()} rows</option>)}</select></label>}</div><section className="metric-grid"><MetricCard label="Average FPS" value={formatNumber(app.averageFps)} unit=" fps" note="application presents" /><MetricCard label="1% low" value={formatNumber(app.low1)} unit=" fps" note="slowest 1% of frames" /><MetricCard label="0.1% low" value={formatNumber(app.low01)} unit=" fps" note="slowest 0.1% of frames" /><MetricCard label="Stutter" value={formatNumber(app.stutterPercent)} unit="%" note={app.stutterThreshold ? `frames > ${app.stutterThreshold.toFixed(1)} ms` : 'not available'} /><MetricCard label="Frame time" value={formatNumber(app.averageFrameTime)} unit=" ms" note={`${app.validFrames.toLocaleString()} valid frames`} quiet />{display && <MetricCard label="Displayed FPS" value={formatNumber(display.averageFps)} unit=" fps" note="display timing" quiet />}</section><div className="insight-grid"><section className="data-block chart-block"><div className="block-heading row-heading"><span>Frame pacing</span><div className="segmented">{(['frame', 'fps', 'distribution'] as const).map((mode) => <button className={chartMode === mode ? 'active' : ''} key={mode} onClick={() => setChartMode(mode)}>{mode === 'frame' ? 'Frame time' : mode === 'fps' ? 'FPS' : 'Distribution'}</button>)}</div></div>{chartMode === 'distribution' ? <Distribution title="Present modes" items={group.presentModes} /> : <Chart appSeries={group.appSeries} displaySeries={group.displaySeries} mode={chartMode} />}</section><section className="metadata-stack"><Distribution title="Present mode / flip model" items={group.presentModes} /><Distribution title="Present runtime" items={group.runtimes} /><Distribution title="Frame type" items={group.frameTypes} /></section></div><section className="data-block stats-block"><div className="block-heading">Timing detail</div><div className="stats-line"><span><b>Median</b>{formatNumber(app.medianFrameTime)} ms</span><span><b>P95</b>{formatNumber(app.p95FrameTime)} ms</span><span><b>P99</b>{formatNumber(app.p99FrameTime)} ms</span><span><b>Worst</b>{formatNumber(app.maxFrameTime)} ms</span><span><b>Generated</b>{group.generatedFrames.toLocaleString()}</span><span><b>Displayed rows</b>{group.displayedRows.toLocaleString()}</span><span><b>Missing display</b>{group.droppedRows.toLocaleString()}</span></div></section><MetricTable metrics={group.metrics} /><RawTable analysis={group} /></main>
}

function CompareView({ captures, getGroup }: { captures: CaptureRecord[]; getGroup: (capture: CaptureRecord) => GroupAnalysis }) {
  const comparisons = captures.map((capture) => ({ capture, group: getGroup(capture) }))
  return <main className="content"><div className="eyebrow">Comparison</div><h1>Capture overview</h1><p className="subline">Compare the active source group from each loaded file.</p><section className="data-block comparison-block"><div className="block-heading">Headline metrics</div><div className="comparison-table"><div className="comparison-row comparison-header"><span>Capture</span><span>Avg FPS</span><span>1% low</span><span>0.1% low</span><span>Stutter</span><span>Frame time</span></div>{comparisons.map(({ capture, group }) => <div className="comparison-row" key={capture.id}><span className="comparison-file">{capture.fileName}<small>{group.appName || 'Unknown application'}</small></span><span>{formatNumber(group.app.averageFps)} fps</span><span>{formatNumber(group.app.low1)} fps</span><span>{formatNumber(group.app.low01)} fps</span><span>{formatNumber(group.app.stutterPercent)}%</span><span>{formatNumber(group.app.averageFrameTime)} ms</span></div>)}</div></section><section className="data-block comparison-notes"><div className="block-heading">Loaded captures</div><div className="muted">Use the capture tabs on the left to inspect each run’s charts, distributions, metadata, and raw frames. Every file is held in memory only.</div></section></main>
}

function App() {
  const [captures, setCaptures] = useState<CaptureRecord[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [view, setView] = useState<View>('overview')
  const [dragging, setDragging] = useState(false)
  const [loading, setLoading] = useState<{ current: number; total: number; names: string[] } | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const fileInput = useRef<HTMLInputElement>(null)

  const parseOne = useCallback((file: File) => new Promise<CaptureRecord>((resolve, reject) => {
    const id = idFor()
    const worker = new Worker(new URL('./parserWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent) => {
      if (event.data.type === 'complete') { worker.terminate(); resolve(event.data.record as CaptureRecord) }
      if (event.data.type === 'error') { worker.terminate(); reject(new Error(`${file.name}: ${event.data.message}`)) }
    }
    worker.onerror = () => { worker.terminate(); reject(new Error(`${file.name}: worker failed while parsing.`)) }
    worker.postMessage({ id, file })
  }), [])

  const addFiles = useCallback(async (incoming: FileList | File[]) => {
    const files = [...incoming].filter((file) => file.name.toLowerCase().endsWith('.csv'))
    if (!files.length) { setErrors(['Choose one or more .csv files to begin.']); return }
    setErrors([]); setLoading({ current: 0, total: files.length, names: files.map((file) => file.name) })
    const added: CaptureRecord[] = []
    const failed: string[] = []
    for (const file of files) {
      try { added.push(await parseOne(file)) } catch (error) { failed.push(error instanceof Error ? error.message : `${file.name}: unable to parse`) }
      setLoading((state) => state ? { ...state, current: state.current + 1 } : null)
    }
    setCaptures((previous) => [...previous, ...added])
    if (added.length) { setActiveId(added[0].id); setView('capture') }
    if (failed.length) setErrors(failed)
    setLoading(null)
  }, [parseOne])

  const active = captures.find((capture) => capture.id === activeId) ?? captures[0]
  const groupKeys = useMemo(() => new Map(captures.map((capture) => [capture.id, capture.groups[0]?.key])), [captures])
  const getGroup = useCallback((capture: CaptureRecord) => capture.groups.find((group) => group.key === groupKeys.get(capture.id))?.analysis ?? capture.groups[0].analysis, [groupKeys])
  const changeGroup = (capture: CaptureRecord, key: string) => {
    const selected = capture.groups.find((group) => group.key === key)
    if (!selected) return
    groupKeys.set(capture.id, key)
    setCaptures((items) => items.map((item) => item.id === capture.id ? { ...item } : item))
  }
  const removeCapture = (id: string) => {
    const next = captures.filter((capture) => capture.id !== id)
    setCaptures(next)
    if (activeId === id) { setActiveId(next[0]?.id ?? null); setView(next.length ? 'capture' : 'overview') }
  }

  if (!captures.length) return <div className="app-shell"><header className="topbar"><div className="brand-mark"><span>PM</span><b>PresentMon Analyzer</b></div><span className="privacy-chip">Local only</span></header><main className="landing"><div className="landing-copy"><div className="eyebrow">Frame performance, without the noise</div><h1>Read your PresentMon captures clearly.</h1><p>Drop in one or more CSV files to inspect FPS, lows, frame pacing, flip models, stutters, and every source metric in one dark, focused workspace.</p></div><div className={`drop-zone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void addFiles(event.dataTransfer.files) }} onClick={() => fileInput.current?.click()} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click() }}><input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={(event) => { if (event.target.files) void addFiles(event.target.files) }} /><div className="upload-icon"><UploadIcon /></div><strong>Drop PresentMon CSV files here</strong><span>or choose files from your computer</span><small>Processed locally in your browser · frame-level CSVs only</small></div>{loading && <div className="loading-line">Parsing {loading.current} of {loading.total} files…</div>}{errors.length > 0 && <div className="error-list">{errors.map((error) => <div key={error}>{error}</div>)}</div>}<div className="landing-foot"><span>Built for desktop analysis</span><span>Black · grey · no distractions</span></div></main></div>

  return <div className="app-shell"><header className="topbar"><button className="brand-mark brand-button" onClick={() => setView('overview')}><span>PM</span><b>PresentMon Analyzer</b></button><div className="topbar-actions"><span className="privacy-chip">Local only</span><button className="text-button" onClick={() => fileInput.current?.click()}>+ Add captures</button><input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={(event) => { if (event.target.files) void addFiles(event.target.files) }} /></div></header><div className="workspace"><aside className="sidebar"><div className="side-heading"><span>Captures</span><span className="count-badge">{captures.length}</span></div><button className={`nav-item ${view === 'compare' ? 'selected' : ''}`} onClick={() => setView('compare')}><span className="nav-icon">≡</span>Overview / compare</button><div className="capture-list">{captures.map((capture) => <div className={`capture-item ${view === 'capture' && active?.id === capture.id ? 'selected' : ''}`} key={capture.id}><button onClick={() => { setActiveId(capture.id); setView('capture') }}><span className="capture-dot" /><span className="capture-name">{capture.fileName}<small>{capture.groups[0]?.analysis.appName || 'Unknown application'}</small></span></button><button className="remove-button" aria-label={`Remove ${capture.fileName}`} onClick={() => removeCapture(capture.id)}>×</button></div>)}</div><div className="sidebar-foot"><span>CSV data stays in this tab</span><span>v0.1</span></div></aside>{loading && <div className="loading-banner">Parsing {loading.current} / {loading.total} capture{loading.total === 1 ? '' : 's'}…</div>}{errors.length > 0 && <div className="toast-errors">{errors.map((error) => <div key={error}>{error}</div>)}</div>}{view === 'compare' ? <CompareView captures={captures} getGroup={getGroup} /> : active ? <CaptureView capture={active} group={getGroup(active)} onGroupChange={(key) => changeGroup(active, key)} /> : null}</div></div>
}

export default App
