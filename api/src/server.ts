import cors from "cors";
import express from "express";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFetchRouter } from "./routes/fetch.js";
import { createRenderRouter } from "./routes/render.js";

const port = Number(process.env.PORT ?? 3001);

async function readConfigJson(): Promise<unknown> {
  const configuredPath = process.env.CONFIG_PATH;
  const candidatePaths = configuredPath
    ? [path.isAbsolute(configuredPath) ? configuredPath : path.resolve(process.cwd(), configuredPath)]
    : [path.resolve(process.cwd(), "config.json"), path.resolve(process.cwd(), "..", "config.json")];

  let lastReadError: unknown = undefined;
  for (const candidatePath of candidatePaths) {
    try {
      const raw = await readFile(candidatePath, "utf8");
      try {
        return JSON.parse(raw) as unknown;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const parseError = new Error(`Failed to parse config JSON at ${candidatePath}: ${message}`);
        (parseError as NodeJS.ErrnoException).code = "EJSONPARSE";
        throw parseError;
      }
    } catch (error) {
      lastReadError = error;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" && !configuredPath) continue;
      throw error;
    }
  }

  throw lastReadError ?? Object.assign(new Error("Config file not found"), { code: "ENOENT" });
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use("/api/fetch", createFetchRouter());
  app.use("/api/render", createRenderRouter());

  app.get("/api/config", async (_req, res) => {
    try {
      const config = await readConfigJson();
      res.status(200).json(config);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        res.status(404).json({ error: { code: "CONFIG_NOT_FOUND", message: "Config file not found" } });
        return;
      }
      if (code === "EJSONPARSE") {
        const message = error instanceof Error ? error.message : "Failed to parse config JSON";
        res.status(500).json({ error: { code: "CONFIG_PARSE_ERROR", message } });
        return;
      }

      const message = error instanceof Error ? error.message : "Failed to read config";
      res.status(500).json({ error: { code: "CONFIG_READ_ERROR", message } });
    }
  });

  return app;
}

function isEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === path.resolve(entry);
}

if (isEntrypoint()) {
  const app = createApp();
  app.listen(port, () => {
    console.log(`API server listening on http://localhost:${port}`);
  });
}
