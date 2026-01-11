import express from "express";
import { RenderJobValidationError, createRenderJob, getRenderJob } from "../services/renderJobs.js";

type RenderRequestBody = {
  configPath?: string;
  config?: unknown;
  outFileName?: string;
  timeoutMs?: number;
};

export function createRenderRouter(): express.Router {
  const router = express.Router();

  router.post("/", async (req, res) => {
    const body = (req.body ?? {}) as RenderRequestBody;

    try {
      const job = await createRenderJob(body);
      res.status(202).json({
        ...job,
        statusUrl: `/api/render/${job.jobId}`,
      });
    } catch (error) {
      if (error instanceof RenderJobValidationError) {
        res.status(400).json({ error: error.message, details: error.details });
        return;
      }
      res.status(500).json({ error: error instanceof Error ? error.message : "Unknown error" });
    }
  });

  router.get("/:jobId", (req, res) => {
    const job = getRenderJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    res.status(200).json(job);
  });

  return router;
}

