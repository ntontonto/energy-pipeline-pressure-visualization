# Energy Pipeline Pressure Visualization

A Node.js + TypeScript CLI tool that generates 9:16 YouTube Shorts MP4 videos visualizing EU natural gas import pressure dynamics.

## Features

- **Eurostat Data Integration**: Fetches real monthly natural gas import data (nrg_ti_gasm dataset) with automatic caching
- **Flow Simulation**: Models gas flow from supplier countries to EU importer "tanks" with configurable demand rates
- **Supply Shock Events**: Simulate supply disruptions (e.g., Russian gas cutoff) and see which countries drain first
- **Visual Output**: 1080x1920 @ 60fps MP4 video suitable for YouTube Shorts, TikTok, or Instagram Reels

## Installation

```bash
# Clone and install dependencies
pnpm install

# Build TypeScript
pnpm build
```

### Prerequisites

- Node.js >= 18
- pnpm
- ffmpeg (must be in PATH)

On macOS:
```bash
brew install ffmpeg
```

On Ubuntu/Debian:
```bash
sudo apt install ffmpeg
```

## Usage

### Generate Video with Default Config

```bash
pnpm render --out output.mp4
```

## API

Start the API server (default `http://localhost:3001`):

```bash
pnpm start
```

### POST /api/fetch

Runs `energy-viz fetch` and returns execution logs (stdout/stderr) and cache file listing.

```bash
curl -sS -X POST http://localhost:3001/api/fetch \
  -H 'content-type: application/json' \
  -d '{"timeoutMs":300000}'
```

### Use Custom Configuration

```bash
# Initialize a config file
pnpm render --init-config my-config.json

# Edit my-config.json as needed, then render
pnpm render --config my-config.json --out custom.mp4
```

### Fetch Data Only (No Rendering)

```bash
pnpm render fetch --config config.json
```

This will fetch Eurostat data, cache it locally, and print summary statistics.

## Configuration

The config file (JSON) supports the following sections:

### video
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| width | number | 1080 | Video width in pixels |
| height | number | 1920 | Video height in pixels |
| fps | number | 60 | Frames per second |
| durationSec | number | 8 | Video duration (6-12 seconds) |
| loopable | boolean | true | Whether the video should loop smoothly |

### data
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| datasetCode | string | "nrg_ti_gasm" | Eurostat dataset code |
| periodStart | string | "2024-01" | Start of data period (YYYY-MM) |
| periodEnd | string | "2024-12" | End of data period (YYYY-MM) |
| euTopN | number | 8 | Number of top EU importers to show |
| partnerTopN | number | 5 | Number of top partner countries to show |
| cacheDir | string | "data/cache" | Directory for cached data |

### sim
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| tickHz | number | 60 | Simulation ticks per second |
| initialStock | number | 0.8 | Initial tank fill level (0-1) |
| baseDemandRate | number | 0.02 | Base demand rate per tick |
| demandVariance | number | 0.3 | Random variance in demand (0-1) |
| flowScale | number | 1.0 | Multiplier for flow rates |
| seed | number | (random) | RNG seed for deterministic output |

### render
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| backgroundColor | string | "#0a0a1a" | Background color |
| pipeColor | string | "#4a9eff" | Pipe color |
| pipeActiveColor | string | "#00d4ff" | Active flow color |
| tankFillColor | string | "#00aaff" | Tank fill color |
| tankEmptyColor | string | "#1a1a2e" | Empty tank color |
| tankStrokeColor | string | "#ffffff" | Tank border color |
| supplierColor | string | "#ff6b35" | Supplier node color |
| textColor | string | "#ffffff" | Label color |
| warningColor | string | "#ff4444" | Warning/highlight color |
| highlightTop | number | 3 | Number of draining tanks to highlight |
| showLabels | boolean | true | Show country labels |

### events

Array of supply events:

```json
{
  "events": [
    {
      "type": "SUPPLY_SHOCK",
      "time": 0.3,
      "supplier": "RUS",
      "valveMul": 0.3
    },
    {
      "type": "RECOVERY",
      "time": 0.8,
      "supplier": "RUS"
    }
  ]
}
```

- `type`: "SUPPLY_SHOCK" or "RECOVERY"
- `time`: Normalized time (0-1) when event occurs
- `supplier`: ISO3 country code or "ALL"
- `valveMul`: For shocks, multiplier for valve (0.3 = 70% reduction)

## Example Scenarios

### Russian Gas Cutoff

```json
{
  "events": [
    {
      "type": "SUPPLY_SHOCK",
      "time": 0.25,
      "supplier": "RUS",
      "valveMul": 0.1
    }
  ]
}
```

### Multiple Supply Disruptions

```json
{
  "events": [
    {
      "type": "SUPPLY_SHOCK",
      "time": 0.2,
      "supplier": "RUS",
      "valveMul": 0.2
    },
    {
      "type": "SUPPLY_SHOCK",
      "time": 0.4,
      "supplier": "NOR",
      "valveMul": 0.5
    },
    {
      "type": "RECOVERY",
      "time": 0.7,
      "supplier": "NOR"
    }
  ]
}
```

## Data Source

This tool uses the Eurostat dataset **nrg_ti_gasm** (Imports of natural gas by partner country - monthly data).

- **Source**: [Eurostat](https://ec.europa.eu/eurostat)
- **License**: Eurostat data is free for reuse with attribution
- **Attribution**: "Data source: Eurostat"

If the Eurostat API is unavailable, the tool falls back to representative data based on 2023-2024 EU gas import patterns.

## Project Structure

```
src/
├── cli.ts              # CLI entry point
├── config.ts           # Zod schema validation
├── data/
│   └── eurostat.ts     # Data fetching and caching
├── sim/
│   └── model.ts        # Flow simulation model
└── render/
    ├── canvas.ts       # Canvas 2D rendering
    └── encode.ts       # FFmpeg video encoding
```

## License

MIT
