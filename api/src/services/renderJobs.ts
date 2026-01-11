import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve, relative, isAbsolute, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { executeCommandStreaming } from "./cli.js";

type RenderJobStage =
  | "queued"
  | "running"
  | "fetching_data"
  | "simulation"
  | "encoding"
  | "finalizing"
  | "completed"
  | "failed";

export type RenderJobRecord = {
  jobId: string;
  createdAt: string;
  updatedAt: string;
  stage: RenderJobStage;
  message?: string;
  progressPercent?: number;
  outputPath: string;
  configPath?: string;
  logPath: string;
  exitCode?: number;
  error?: string;
};

export type CreateRenderJobInput = {
  configPath?: string;
  config?: unknown;
  outFileName?: string;
  timeoutMs?: number;
};

export class RenderJobValidationError extends Error {
  readonly details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "RenderJobValidationError";
    this.details = details;
  }
}

const repoRoot = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "..");
})();

const storageRoot = resolve(repoRoot, "api", "storage");
const jobsDir = resolve(storageRoot, "jobs");
const outputsDir = resolve(storageRoot, "outputs");
const configsDir = resolve(storageRoot, "configs");
const logsDir = resolve(storageRoot, "logs");

function ensureStorageDirs(): void {
  mkdirSync(jobsDir, { recursive: true });
  mkdirSync(outputsDir, { recursive: true });
  mkdirSync(configsDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
}

function nowIso(): string {
  return new Date().toISOString();
}

function atomicWriteJson(path: string, value: unknown): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, path);
}

function jobFilePath(jobId: string): string {
  return resolve(jobsDir, `${jobId}.json`);
}

function assertPathInsideRepoRoot(inputPath: string, fieldName: string): string {
  const resolved = isAbsolute(inputPath) ? resolve(inputPath) : resolve(repoRoot, inputPath);
  const rel = relative(repoRoot, resolved);
  if (rel.startsWith("..") || rel === "") {
    throw new RenderJobValidationError(`${fieldName} must be inside the repository`, {
      field: fieldName,
      value: inputPath,
    });
  }
  return resolved;
}

function sanitizeOutFileName(outFileName: string): string {
  const base = basename(outFileName);
  if (base !== outFileName) {
    throw new RenderJobValidationError("outFileName must be a simple filename (no directories)");
  }
  if (!base.toLowerCase().endsWith(".mp4")) {
    throw new RenderJobValidationError("outFileName must end with .mp4");
  }
  if (!/^[a-zA-Z0-9._-]+\.mp4$/.test(base)) {
    throw new RenderJobValidationError("outFileName contains invalid characters");
  }
  return base;
}

async function validateInlineConfig(config: unknown): Promise<unknown> {
  const { ConfigSchema } = await import("../../../src/config.js");
  const parsed = ConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new RenderJobValidationError("config is invalid", {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

export async function createRenderJob(input: CreateRenderJobInput): Promise<RenderJobRecord> {
  ensureStorageDirs();

  const timeoutMs =
    typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? input.timeoutMs : undefined;
  if (typeof timeoutMs === "number") {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60 * 60 * 1000) {
      throw new RenderJobValidationError("timeoutMs must be an integer between 1 and 3600000");
    }
  }

  const jobId = randomUUID();
  const outputFileName = typeof input.outFileName === "string" ? sanitizeOutFileName(input.outFileName) : `${jobId}.mp4`;
  const outputPath = resolve(outputsDir, outputFileName);
  const logPath = resolve(logsDir, `${jobId}.log`);

  let configPath: string | undefined;

  if (typeof input.configPath === "string" && input.configPath.trim().length > 0) {
    configPath = assertPathInsideRepoRoot(input.configPath, "configPath");
    if (!existsSync(configPath)) {
      throw new RenderJobValidationError("configPath does not exist", { configPath: input.configPath });
    }
  }

  if (typeof input.config !== "undefined") {
    const validated = await validateInlineConfig(input.config);
    const configOutPath = resolve(configsDir, `${jobId}.json`);
    atomicWriteJson(configOutPath, validated);
    configPath = configOutPath;
  }

  const createdAt = nowIso();
  const record: RenderJobRecord = {
    jobId,
    createdAt,
    updatedAt: createdAt,
    stage: "queued",
    outputPath,
    configPath,
    logPath,
  };

  atomicWriteJson(jobFilePath(jobId), record);

  void runRenderJob(record, { timeoutMs }).catch((error) => {
    const failed = {
      ...record,
      updatedAt: nowIso(),
      stage: "failed" as const,
      error: error instanceof Error ? error.message : String(error),
    };
    atomicWriteJson(jobFilePath(jobId), failed);
  });

  return record;
}

export function getRenderJob(jobId: string): RenderJobRecord | null {
  ensureStorageDirs();
  const path = jobFilePath(jobId);
  if (!existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8")) as RenderJobRecord;
  return raw;
}

function updateJob(job: RenderJobRecord, patch: Partial<RenderJobRecord>): RenderJobRecord {
  const next: RenderJobRecord = { ...job, ...patch, updatedAt: nowIso() };
  atomicWriteJson(jobFilePath(job.jobId), next);
  return next;
}

function parseProgressFromLine(line: string): Partial<RenderJobRecord> | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed === "Fetching data...") return { stage: "fetching_data", message: trimmed, progressPercent: undefined };
  if (trimmed === "Running simulation...") return { stage: "simulation", message: trimmed, progressPercent: undefined };
  if (trimmed === "Starting ffmpeg encoder...") return { stage: "encoding", message: trimmed, progressPercent: 0 };
  if (trimmed.startsWith("Encoding:")) {
    const match = trimmed.match(/^Encoding:\s+(\d+)%/);
    const pct = match ? Number(match[1]) : undefined;
    return {
      stage: "encoding",
      message: trimmed,
      progressPercent: typeof pct === "number" && Number.isFinite(pct) ? pct : undefined,
    };
  }
  if (trimmed.startsWith("Video saved to:")) return { stage: "finalizing", message: trimmed, progressPercent: 100 };
  if (trimmed.includes("Done! Video generated successfully.")) {
    return { stage: "completed", message: trimmed, progressPercent: 100 };
  }

  return null;
}

async function runRenderJob(
  initial: RenderJobRecord,
  options: { timeoutMs?: number },
): Promise<void> {
  let job = updateJob(initial, { stage: "running", message: "Starting render..." });

  const logStream = createWriteStream(job.logPath, { flags: "a" });

  const args: string[] = ["render", "--out", job.outputPath];
  if (job.configPath) {
    args.push("--config", job.configPath);
  }

  let stdoutLineBuffer = "";

  try {
    const result = await executeCommandStreaming("energy-viz", args, {
      cwd: repoRoot,
      timeoutMs: options.timeoutMs,
      rejectOnNonZeroExit: false,
      onStdoutChunk: (chunk) => {
        logStream.write(chunk);
        stdoutLineBuffer += chunk;

        while (true) {
          const idx = stdoutLineBuffer.indexOf("\n");
          if (idx === -1) break;
          const line = stdoutLineBuffer.slice(0, idx);
          stdoutLineBuffer = stdoutLineBuffer.slice(idx + 1);
          const progress = parseProgressFromLine(line);
          if (progress) job = updateJob(job, progress);
        }
      },
      onStderrChunk: (chunk) => {
        logStream.write(chunk);
      },
    });

    job = updateJob(job, { exitCode: result.exitCode });

    const outputOk = existsSync(job.outputPath) && statSync(job.outputPath).size > 0;
    if (result.exitCode === 0 && outputOk) {
      job = updateJob(job, { stage: "completed", message: "Render completed", progressPercent: 100 });
      return;
    }

    const tail = (result.stderr || result.stdout).slice(-4_000);
    job = updateJob(job, {
      stage: "failed",
      error: `Render failed (exitCode=${result.exitCode}). ${tail}`,
    });
  } finally {
    logStream.end();
  }
}

