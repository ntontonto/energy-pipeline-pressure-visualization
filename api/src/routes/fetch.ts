import express from "express";
import { existsSync, readdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecuteCommandError, executeCommand } from "../services/cli.js";

type FetchRequestBody = {
  configPath?: string;
  timeoutMs?: number;
};

function getRepoRootFromHere(): string {
  const apiSrcDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
  return resolve(apiSrcDir, "..", "..", "..");
}

function resolveConfigPath(repoRoot: string, configPath: string): string {
  const candidate = resolve(repoRoot, configPath);
  const repoRootWithSep = repoRoot.endsWith(sep) ? repoRoot : `${repoRoot}${sep}`;
  if (!(candidate + sep).startsWith(repoRootWithSep) && candidate !== repoRoot) {
    throw new Error("configPath must be within the repository");
  }
  return candidate;
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

type FetchRouterDeps = {
  repoRoot?: string;
  execute?: typeof executeCommand;
};

export function createFetchRouter(deps: FetchRouterDeps = {}): express.Router {
  const router = express.Router();
  const repoRoot = deps.repoRoot ?? getRepoRootFromHere();
  const execute = deps.execute ?? executeCommand;

  router.post("/", async (req, res) => {
    const body = (req.body ?? {}) as FetchRequestBody;

    const requestedTimeoutMs = safeNumber(body.timeoutMs);
    const timeoutMs =
      typeof requestedTimeoutMs === "number" ?
        Math.min(Math.max(requestedTimeoutMs, 1_000), 10 * 60_000)
      : 5 * 60_000;

    let configAbsPath: string | null = null;
    if (typeof body.configPath === "string" && body.configPath.trim() !== "") {
      try {
        configAbsPath = resolveConfigPath(repoRoot, body.configPath.trim());
      } catch (error) {
        res.status(400).json({
          ok: false,
          error: error instanceof Error ? error.message : "Invalid configPath",
        });
        return;
      }
      if (!existsSync(configAbsPath)) {
        res.status(400).json({
          ok: false,
          error: `Config file not found: ${body.configPath}`,
        });
        return;
      }
    } else {
      const defaultConfig = resolve(repoRoot, "config.json");
      configAbsPath = existsSync(defaultConfig) ? defaultConfig : null;
    }

    const startedAt = Date.now();
    const args = ["fetch", ...(configAbsPath ? ["--config", configAbsPath] : [])];

    try {
      const result = await execute("energy-viz", args, {
        cwd: repoRoot,
        timeoutMs,
        rejectOnNonZeroExit: true,
      });

      const cacheDirAbs = resolve(repoRoot, "data", "cache");
      const cacheFiles =
        existsSync(cacheDirAbs) ?
          readdirSync(cacheDirAbs, { withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .filter((name) => name.endsWith(".json"))
        : [];

      res.status(200).json({
        ok: true,
        command: { command: "energy-viz", args, cwd: repoRoot, timeoutMs },
        result,
        cache: {
          dir: "data/cache",
          absoluteDir: cacheDirAbs,
          files: cacheFiles,
          count: cacheFiles.length,
        },
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      if (error instanceof ExecuteCommandError) {
        res.status(500).json({
          ok: false,
          command: { command: error.command, args: error.args, cwd: error.cwd },
          stdout: error.stdout,
          stderr: error.stderr,
          exitCode: error.exitCode,
          signal: error.signal,
          error: error.message,
          durationMs: Date.now() - startedAt,
        });
        return;
      }

      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : "Unknown error",
        durationMs: Date.now() - startedAt,
      });
    }
  });

  return router;
}
