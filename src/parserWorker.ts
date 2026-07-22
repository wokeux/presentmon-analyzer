import Papa from 'papaparse'
import { analyzeRows } from './analysis'
import type { Cell } from './types'

type ParseRequest = { id: string; file: File }

self.onmessage = (event: MessageEvent<ParseRequest>) => {
  const { id, file } = event.data
  const rows: Cell[][] = []
  let headers: string[] = []
  Papa.parse<Record<string, string>>(file, {
    header: true,
    skipEmptyLines: 'greedy',
    worker: false,
    chunkSize: 1024 * 1024,
    chunk: (chunk, parser) => {
      if (!headers.length) headers = chunk.meta.fields ?? []
      chunk.data.forEach((record) => rows.push(headers.map((header) => record[header] ?? '')))
      self.postMessage({ type: 'progress', id, value: Math.min(95, Math.round((rows.length / Math.max(1, file.size / 120)) * 100)) })
      if (rows.length > 1_500_000) parser.abort()
    },
    complete: () => {
      try {
        if (!headers.length || !rows.length) throw new Error('The file is empty or has no readable rows.')
        const record = analyzeRows(id, file.name, file.size, headers, rows)
        self.postMessage({ type: 'complete', id, record })
      } catch (error) {
        self.postMessage({ type: 'error', id, message: error instanceof Error ? error.message : 'Unable to analyze this CSV.' })
      }
    },
    error: (error) => self.postMessage({ type: 'error', id, message: error.message }),
  })
}
