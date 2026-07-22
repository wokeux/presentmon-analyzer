# PresentMon Analyzer

A private, browser-only PresentMon CSV inspector with a grayscale desktop UI.

## Run locally

```bash
pnpm install
pnpm dev
```

Open the local Vite URL, then drop one or more frame-level PresentMon `.csv` files into the upload area. Captures are parsed in a Web Worker and are never sent to a server.

## Verify a production build

```bash
pnpm run build
```

The app accepts frame-level CSVs such as `PresentMon-*.csv`. Summary `*-stats.csv` files do not contain enough per-frame data for the requested analysis.
