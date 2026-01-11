import { z } from 'zod';
import { readFileSync } from 'node:fs';

// Video settings schema
const VideoConfigSchema = z.object({
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  fps: z.number().int().positive().default(60),
  durationSec: z.number().positive().min(6).max(12).default(8),
  loopable: z.boolean().default(true),
});

// Data filtering settings
const DataConfigSchema = z.object({
  datasetCode: z.string().default('nrg_ti_gasm'),
  periodStart: z.string().regex(/^\d{4}-\d{2}$/).default('2024-01'),
  periodEnd: z.string().regex(/^\d{4}-\d{2}$/).default('2024-12'),
  euTopN: z.number().int().positive().default(8),
  partnerTopN: z.number().int().positive().default(5),
  cacheDir: z.string().default('data/cache'),
});

// Simulation parameters
const SimConfigSchema = z.object({
  tickHz: z.number().positive().default(60),
  initialStock: z.number().min(0).max(1).default(0.8),
  baseDemandRate: z.number().positive().default(0.02),
  demandVariance: z.number().min(0).max(1).default(0.3),
  flowScale: z.number().positive().default(1.0),
  seed: z.number().int().optional(),
});

// Event types
const SupplyShockEventSchema = z.object({
  type: z.literal('SUPPLY_SHOCK'),
  time: z.number().min(0).max(1), // normalized time (0-1 of video duration)
  supplier: z.string(), // ISO3 code or 'ALL'
  valveMul: z.number().min(0).max(1), // multiplier (e.g., 0.7 for -30%)
});

const RecoveryEventSchema = z.object({
  type: z.literal('RECOVERY'),
  time: z.number().min(0).max(1),
  supplier: z.string(),
});

const EventSchema = z.discriminatedUnion('type', [
  SupplyShockEventSchema,
  RecoveryEventSchema,
]);

// Render settings
const RenderConfigSchema = z.object({
  backgroundColor: z.string().default('#0a0a1a'),
  pipeColor: z.string().default('#4a9eff'),
  pipeActiveColor: z.string().default('#00d4ff'),
  tankFillColor: z.string().default('#00aaff'),
  tankEmptyColor: z.string().default('#1a1a2e'),
  tankStrokeColor: z.string().default('#ffffff'),
  supplierColor: z.string().default('#ff6b35'),
  textColor: z.string().default('#ffffff'),
  warningColor: z.string().default('#ff4444'),
  highlightTop: z.number().int().positive().default(3),
  showLabels: z.boolean().default(true),
  pipeMinWidth: z.number().positive().default(2),
  pipeMaxWidth: z.number().positive().default(20),
  tankRadius: z.number().positive().default(60),
  supplierRadius: z.number().positive().default(40),
});

// Main config schema
export const ConfigSchema = z.object({
  video: VideoConfigSchema.default({}),
  data: DataConfigSchema.default({}),
  sim: SimConfigSchema.default({}),
  render: RenderConfigSchema.default({}),
  events: z.array(EventSchema).default([
    { type: 'SUPPLY_SHOCK', time: 0.3, supplier: 'RUS', valveMul: 0.3 },
  ]),
});

export type Config = z.infer<typeof ConfigSchema>;
export type VideoConfig = z.infer<typeof VideoConfigSchema>;
export type DataConfig = z.infer<typeof DataConfigSchema>;
export type SimConfig = z.infer<typeof SimConfigSchema>;
export type RenderConfig = z.infer<typeof RenderConfigSchema>;
export type Event = z.infer<typeof EventSchema>;
export type SupplyShockEvent = z.infer<typeof SupplyShockEventSchema>;
export type RecoveryEvent = z.infer<typeof RecoveryEventSchema>;

export function loadConfig(configPath: string): Config {
  const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
  return ConfigSchema.parse(raw);
}

export function getDefaultConfig(): Config {
  return ConfigSchema.parse({});
}
