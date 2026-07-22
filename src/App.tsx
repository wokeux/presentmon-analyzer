import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import html2canvas from 'html2canvas'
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
const metricDescriptions: Record<string, string> = {
  application: 'The executable that issued this present call. Separate applications or processes in one CSV are analyzed as separate capture groups.',
  processid: 'The Windows process identifier of the application that issued the present call. It distinguishes separate running instances of the same executable.',
  swapchainaddress: 'The memory address of the DirectX swap chain used for this presentation stream. A new address usually means a different window, display surface, or swap chain.',
  frametime: 'The elapsed time between this application frame and the previous one, in milliseconds. Lower and more consistent frame times mean smoother pacing; 16.7 ms corresponds to 60 FPS.',
  msbetweenpresents: 'The time between consecutive calls to Present by the application, in milliseconds. It shows how regularly the game submits frames to the graphics system.',
  presentedframetime: 'The interval between application frames that were actually presented, in milliseconds. This can differ from Frame Time when frames are dropped or generated.',
  msbetweendisplaychange: 'The time between visible display changes, in milliseconds. It reflects the pacing of frames that reached the screen rather than every frame the application submitted.',
  displayedtime: 'How long this frame remained visible on the display, in milliseconds. It can be longer than one refresh interval when the display repeats a frame.',
  displayedframetime: 'The frame interval for frames confirmed as displayed, in milliseconds. Use it to judge what the viewer actually saw when it is available.',
  presentmode: 'The presentation path chosen by Windows and the driver. Independent Flip usually bypasses desktop composition; Composed Flip passes through the Desktop Window Manager and can add overhead.',
  presentruntime: 'The graphics API/runtime that submitted the present call, such as DXGI for DirectX, Vulkan, D3D9, or OpenGL.',
  frametype: 'PresentMon’s classification of whether the row represents an application-rendered frame or a generated/interpolated frame. It is kept in the full metrics table for reference.',
  syncinterval: 'The requested number of display refresh intervals to wait before presenting. A value of 1 generally requests v-sync; 0 requests no refresh wait.',
  allowstearing: 'Whether this present call was allowed to tear instead of waiting for a display refresh. It only takes effect when the operating system, driver, and display mode permit it.',
  cpustarttime: 'The CPU timestamp, in seconds from the start of the capture, when PresentMon recorded the start of this present event.',
  cpubusy: 'The amount of CPU execution time used by the captured process during this frame interval, in milliseconds. This is time the process was actively running on CPU cores—not time spent sleeping, waiting for the GPU, or waiting on other work. Multi-threaded CPU work can make it exceed the frame interval.',
  gpubusy: 'The amount of GPU time spent executing the application’s work for this frame, in milliseconds. It is GPU execution time, not the total wall-clock frame time; CPU and GPU work can overlap.',
}

const metricDescription = (name: string) => metricDescriptions[name.toLowerCase().replace(/[^a-z0-9]/g, '')] ?? `This is the ${titleCase(name)} field as recorded in the source CSV. This build does not have a verified PresentMon-specific definition for it, so do not infer meaning from the value alone.`
const fileStem = (value: string) => value.replace(/\.csv$/i, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'presentmon-results'

const download = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

const reportText = (capture: CaptureRecord, group: GroupAnalysis) => {
  const app = group.app
  const display = group.display
  const distributionText = (title: string, items: Array<{ label: string; count: number; percentage: number }>) => [title, ...items.map((item) => `  ${item.label}: ${item.count.toLocaleString()} (${item.percentage.toFixed(1)}%)`)]
  const metrics = group.metrics.map((metric) => {
    const label = `${titleCase(metric.name)}${metric.unit ? ` (${metric.unit})` : ''}`
    if (metric.kind === 'numeric') return `  ${label}: mean ${formatNumber(metric.mean)}, p95 ${formatNumber(metric.p95)}, min ${formatNumber(metric.min)}, max ${formatNumber(metric.max)}`
    return `  ${label}: ${metric.validCount.toLocaleString()} values${metric.values?.length ? ` — ${metric.values.slice(0, 4).map((value) => `${value.label} (${value.percentage.toFixed(1)}%)`).join(', ')}` : ''}`
  })
  return [
    'PresentMon Analyzer report',
    `Capture: ${capture.fileName}`,
    `Application: ${group.appName || 'Unknown application'}`,
    `Rows: ${group.rowCount.toLocaleString()}`,
    `Duration: ${formatDuration(group.duration)}`,
    '',
    'Headline metrics',
    `  Average FPS: ${formatNumber(app.averageFps)} fps`,
    `  1% low: ${formatNumber(app.low1)} fps`,
    `  0.1% low: ${formatNumber(app.low01)} fps`,
    `  Stutter: ${formatNumber(app.stutterPercent)}%${app.stutterThreshold ? ` (frames above ${app.stutterThreshold.toFixed(1)} ms)` : ''}`,
    `  Average frame time: ${formatNumber(app.averageFrameTime)} ms`,
    ...(display ? [`  Displayed FPS: ${formatNumber(display.averageFps)} fps`] : []),
    '',
    'Timing detail',
    `  Median: ${formatNumber(app.medianFrameTime)} ms`,
    `  P95: ${formatNumber(app.p95FrameTime)} ms`,
    `  P99: ${formatNumber(app.p99FrameTime)} ms`,
    `  Worst: ${formatNumber(app.maxFrameTime)} ms`,
    `  Generated frames: ${group.generatedFrames.toLocaleString()}`,
    `  Displayed rows: ${group.displayedRows.toLocaleString()}`,
    `  Missing display rows: ${group.droppedRows.toLocaleString()}`,
    '',
    ...distributionText('Present mode / flip model', group.presentModes),
    '',
    ...distributionText('Present runtime', group.runtimes),
    '',
    'All metrics',
    ...metrics,
  ].join('\n')
}

function UploadIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14.5v3A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-3" /></svg>
}

function Chart({ appSeries }: { appSeries: SeriesPoint[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const element = ref.current
    const resize = () => setWidth(Math.floor(element.clientWidth))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!ref.current || !width) return
    const app = appSeries.filter((point) => Number.isFinite(point.value))
    if (!app.length) return
    const firstTime = app[0].time
    const x = app.map((point) => point.time - firstTime)
    const appValues = app.map((point) => point.value)
    const series: uPlot.Series[] = [{}, { label: 'Frame time', stroke: '#c5c5c8', width: 1, spanGaps: false, points: { show: false } }]
    const plot = new uPlot({
      width, height: 272,
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: true }, y: { auto: true } },
      axes: [{ stroke: '#67676d', grid: { stroke: '#252528', width: 1 }, ticks: { stroke: '#252528' }, font: '11px ui-monospace, monospace', values: (_u, values) => values.map((value) => `${value.toFixed(1)}s`) }, { stroke: '#67676d', grid: { stroke: '#252528', width: 1 }, ticks: { stroke: '#252528' }, font: '11px ui-monospace, monospace', values: (_u, values) => values.map((value) => `${value.toFixed(1)} ms`) }],
      series,
      legend: { show: false },
    }, [x, appValues], ref.current)
    return () => plot.destroy()
  }, [appSeries, width])
  return <div className="chart-wrap"><div className="chart" ref={ref} />{!appSeries.length && <div className="chart-empty">No usable frame-time series available.</div>}</div>
}

function MetricCard({ label, value, unit, note, quiet = false }: { label: string; value: string; unit?: string; note?: string; quiet?: boolean }) {
  return <div className={`metric-card ${quiet ? 'quiet' : ''}`}><div className="metric-label">{label}</div><div className="metric-value">{value}{unit && <span>{unit}</span>}</div>{note && <div className="metric-note">{note}</div>}</div>
}

function Distribution({ title, items }: { title: string; items: Array<{ label: string; count: number; percentage: number }> }) {
  if (!items.length || (items.length === 1 && items[0].label === 'Unavailable')) return <div className="data-block"><div className="block-heading">{title}</div><div className="muted">Unavailable in this capture</div></div>
  return <div className="data-block"><div className="block-heading">{title}</div><div className="distribution-list">{items.slice(0, 8).map((item) => <div className="distribution-row" key={item.label}><div className="distribution-copy"><span>{item.label}</span><span>{item.percentage.toFixed(1)}%</span></div><div className="bar"><i style={{ width: `${item.percentage}%` }} /></div></div>)}</div></div>
}

function MetricHelp({ name }: { name: string }) {
  return <span className="metric-help" tabIndex={0} aria-label={`About ${titleCase(name)}`}><span className="metric-help-icon" aria-hidden="true">i</span><span className="metric-tooltip" role="tooltip">{metricDescription(name)}</span></span>
}

function MetricTable({ metrics }: { metrics: MetricSummary[] }) {
  const [query, setQuery] = useState('')
  const filtered = metrics.filter((metric) => metric.name.toLowerCase().includes(query.toLowerCase()))
  return <div className="data-block metric-table-block"><div className="block-heading row-heading"><span>All metrics</span><input aria-label="Filter metrics" placeholder="Filter columns" value={query} onChange={(event) => setQuery(event.target.value)} /></div><div className="metric-table"><div className="metric-row metric-header"><span>Metric</span><span>Type</span><span>Mean</span><span>P95</span><span>Min / max</span></div>{filtered.map((metric) => <div className="metric-row" key={metric.name}><span className="metric-name"><span>{titleCase(metric.name)}</span><MetricHelp name={metric.name} /></span><span className="metric-type">{metric.kind}{metric.unit ? ` · ${metric.unit}` : ''}</span>{metric.kind === 'numeric' ? <><span>{formatNumber(metric.mean)}</span><span>{formatNumber(metric.p95)}</span><span>{formatNumber(metric.min)} / {formatNumber(metric.max)}</span></> : <><span>{metric.validCount} values</span><span>—</span><span>{metric.values?.slice(0, 2).map((value) => value.label).join(', ') || '—'}</span></>}</div>)}</div></div>
}

function CaptureView({ capture, group, onGroupChange }: { capture: CaptureRecord; group: GroupAnalysis; onGroupChange: (key: string) => void }) {
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const app = group.app
  const display = group.display
  const exportPng = async () => {
    if (!resultRef.current) return
    setExportError(null)
    setExporting(true)
    try {
      const target = resultRef.current
      const width = Math.ceil(target.scrollWidth)
      const height = Math.ceil(target.scrollHeight)
      const canvas = await html2canvas(target, {
        backgroundColor: '#0a0a0b',
        scale: 2,
        logging: false,
        useCORS: true,
        width,
        height,
        windowWidth: width,
        windowHeight: height,
        scrollX: -window.scrollX,
        scrollY: -window.scrollY,
      })
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('The image could not be created.')
      download(blob, `${fileStem(capture.fileName)}-results.png`)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Unable to create the image.')
    } finally {
      setExporting(false)
    }
  }
  const exportText = () => download(new Blob([reportText(capture, group)], { type: 'text/plain;charset=utf-8' }), `${fileStem(capture.fileName)}-results.txt`)
  return <main className="content">
    <div className="result-export" ref={resultRef}>
      <div className="capture-heading">
        <div>
          <div className="eyebrow">Capture analysis</div>
          <h1>{group.appName || capture.fileName}</h1>
          <p className="subline">{capture.fileName} <span>·</span> {formatBytes(capture.fileSize)} <span>·</span> {formatDuration(group.duration)} <span>·</span> {group.rowCount.toLocaleString()} rows</p>
        </div>
        <div className="capture-controls">
          {capture.groups.length > 1 && <label className="group-picker">Source group<select value={capture.groups.find((entry) => entry.analysis === group)?.key ?? capture.groups[0].key} onChange={(event) => onGroupChange(event.target.value)}>{capture.groups.map((entry) => <option value={entry.key} key={entry.key}>{entry.label} · {entry.analysis.rowCount.toLocaleString()} rows</option>)}</select></label>}
          <div className="export-actions" data-html2canvas-ignore="true"><button className="text-button" disabled={exporting} onClick={() => void exportPng()}>{exporting ? 'Preparing PNG…' : 'Download PNG'}</button><button className="text-button" onClick={exportText}>Download .txt</button></div>
        </div>
      </div>
      {exportError && <div className="export-error" data-html2canvas-ignore="true">{exportError}</div>}
      <section className="metric-grid"><MetricCard label="Average FPS" value={formatNumber(app.averageFps)} unit=" fps" note="application presents" /><MetricCard label="1% low" value={formatNumber(app.low1)} unit=" fps" note="slowest 1% of frames" /><MetricCard label="0.1% low" value={formatNumber(app.low01)} unit=" fps" note="slowest 0.1% of frames" /><MetricCard label="Stutter" value={formatNumber(app.stutterPercent)} unit="%" note={app.stutterThreshold ? `frames > ${app.stutterThreshold.toFixed(1)} ms` : 'not available'} /><MetricCard label="Frame time" value={formatNumber(app.averageFrameTime)} unit=" ms" note={`${app.validFrames.toLocaleString()} valid frames`} quiet />{display && <MetricCard label="Displayed FPS" value={formatNumber(display.averageFps)} unit=" fps" note="display timing" quiet />}</section>
      <div className="insight-grid">
        <section className="data-block chart-block"><div className="block-heading">Frame pacing</div><Chart appSeries={group.appSeries} /></section>
        <section className="metadata-stack"><Distribution title="Present mode / flip model" items={group.presentModes} /><Distribution title="Present runtime" items={group.runtimes} /></section>
      </div>
      <section className="data-block stats-block"><div className="block-heading">Timing detail</div><div className="stats-line"><span><b>Median</b>{formatNumber(app.medianFrameTime)} ms</span><span><b>P95</b>{formatNumber(app.p95FrameTime)} ms</span><span><b>P99</b>{formatNumber(app.p99FrameTime)} ms</span><span><b>Worst</b>{formatNumber(app.maxFrameTime)} ms</span><span><b>Generated</b>{group.generatedFrames.toLocaleString()}</span><span><b>Displayed rows</b>{group.displayedRows.toLocaleString()}</span><span><b>Missing display</b>{group.droppedRows.toLocaleString()}</span></div></section>
      <MetricTable metrics={group.metrics} />
    </div>
  </main>
}

function CompareView({ captures, getGroup }: { captures: CaptureRecord[]; getGroup: (capture: CaptureRecord) => GroupAnalysis }) {
  const comparisons = captures.map((capture) => ({ capture, group: getGroup(capture) }))
  return <main className="content"><div className="eyebrow">Comparison</div><h1>Capture overview</h1><p className="subline">Compare the active source group from each loaded file.</p><section className="data-block comparison-block"><div className="block-heading">Headline metrics</div><div className="comparison-table"><div className="comparison-row comparison-header"><span>Capture</span><span>Avg FPS</span><span>1% low</span><span>0.1% low</span><span>Stutter</span><span>Frame time</span></div>{comparisons.map(({ capture, group }) => <div className="comparison-row" key={capture.id}><span className="comparison-file">{capture.fileName}<small>{group.appName || 'Unknown application'}</small></span><span>{formatNumber(group.app.averageFps)} fps</span><span>{formatNumber(group.app.low1)} fps</span><span>{formatNumber(group.app.low01)} fps</span><span>{formatNumber(group.app.stutterPercent)}%</span><span>{formatNumber(group.app.averageFrameTime)} ms</span></div>)}</div></section><section className="data-block comparison-notes"><div className="block-heading">Loaded captures</div><div className="muted">Use the capture tabs on the left to inspect each run’s charts, distributions, and PresentMon metrics. Every file is held in memory only.</div></section></main>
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

  if (!captures.length) return <div className="app-shell"><header className="topbar"><div className="brand-mark"><span>PM</span><b>PresentMon Analyzer</b></div><span className="privacy-chip">Local only</span></header><main className="landing"><div className="landing-copy"><h1>PresentMon Analyzer</h1><p>Upload a PresentMon CSV to inspect FPS, low percentiles, frame pacing, stutters, and presentation details.</p></div><div className={`drop-zone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void addFiles(event.dataTransfer.files) }} onClick={() => fileInput.current?.click()} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click() }}><input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={(event) => { if (event.target.files) void addFiles(event.target.files) }} /><div className="upload-icon"><UploadIcon /></div><strong>Drop PresentMon CSV files here</strong><span>or choose files from your computer</span><small>Processed locally in your browser · frame-level CSVs only</small></div>{loading && <div className="loading-line">Parsing {loading.current} of {loading.total} files…</div>}{errors.length > 0 && <div className="error-list">{errors.map((error) => <div key={error}>{error}</div>)}</div>}</main></div>

  return <div className="app-shell"><header className="topbar"><button className="brand-mark brand-button" onClick={() => setView('overview')}><span>PM</span><b>PresentMon Analyzer</b></button><div className="topbar-actions"><span className="privacy-chip">Local only</span><button className="text-button" onClick={() => fileInput.current?.click()}>+ Add captures</button><input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={(event) => { if (event.target.files) void addFiles(event.target.files) }} /></div></header><div className="workspace"><aside className="sidebar"><div className="side-heading"><span>Captures</span><span className="count-badge">{captures.length}</span></div><button className={`nav-item ${view === 'compare' ? 'selected' : ''}`} onClick={() => setView('compare')}><span className="nav-icon">≡</span>Overview / compare</button><div className="capture-list">{captures.map((capture) => <div className={`capture-item ${view === 'capture' && active?.id === capture.id ? 'selected' : ''}`} key={capture.id}><button onClick={() => { setActiveId(capture.id); setView('capture') }}><span className="capture-dot" /><span className="capture-name">{capture.fileName}<small>{capture.groups[0]?.analysis.appName || 'Unknown application'}</small></span></button><button className="remove-button" aria-label={`Remove ${capture.fileName}`} onClick={() => removeCapture(capture.id)}>×</button></div>)}</div><div className="sidebar-foot"><span>CSV data stays in this tab</span><span>v0.1</span></div></aside>{loading && <div className="loading-banner">Parsing {loading.current} / {loading.total} capture{loading.total === 1 ? '' : 's'}…</div>}{errors.length > 0 && <div className="toast-errors">{errors.map((error) => <div key={error}>{error}</div>)}</div>}{view === 'compare' ? <CompareView captures={captures} getGroup={getGroup} /> : active ? <CaptureView capture={active} group={getGroup(active)} onGroupChange={(key) => changeGroup(active, key)} /> : null}</div></div>
}

export default App
