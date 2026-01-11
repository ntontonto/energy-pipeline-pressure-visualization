import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFetchRouter } from "../src/routes/fetch.js";

type StartedServer = { baseUrl: string; close: () => Promise<void> };

async function startServer(app: express.Express): Promise<StartedServer> {
  const server = app.listen(0);
  await new Promise<void>((resolvePromise) => server.once("listening", resolvePromise));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: async () => {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
      });
    },
  };
}

test("POST /api/fetch executes energy-viz and returns logs + cache listing", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "energy-viz-repo-"));
  try {
    mkdirSync(resolve(repoRoot, "data", "cache"), { recursive: true });
    writeFileSync(resolve(repoRoot, "config.json"), JSON.stringify({ data: { cacheDir: "data/cache" } }));

    let captured: { command: string; args: readonly string[]; cwd?: string } | null = null;
    const executeStub = async (command: string, args: readonly string[], options: { cwd?: string }) => {
      captured = { command, args, cwd: options.cwd };
      writeFileSync(resolve(repoRoot, "data", "cache", "dummy.json"), JSON.stringify({ ok: true }));
      return { stdout: "stubbed", stderr: "", exitCode: 0, signal: null };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/fetch", createFetchRouter({ repoRoot, execute: executeStub as any }));

    const server = await startServer(app);
    try {
      const response = await fetch(`${server.baseUrl}/api/fetch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ timeoutMs: 1_000 }),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as any;

      assert.equal(json.ok, true);
      assert.equal(json.result.stdout, "stubbed");
      assert.ok(Array.isArray(json.cache.files));
      assert.ok(json.cache.files.includes("dummy.json"));
      assert.equal(json.command.cwd, repoRoot);

      assert.ok(captured);
      assert.equal(captured.command, "energy-viz");
      assert.equal(captured.cwd, repoRoot);
      assert.deepEqual(captured.args.slice(0, 1), ["fetch"]);
      assert.ok(captured.args.includes("--config"));
    } finally {
      await server.close();
    }
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("POST /api/fetch rejects configPath outside repo", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "energy-viz-repo-"));
  try {
    const app = express();
    app.use(express.json());
    app.use("/api/fetch", createFetchRouter({ repoRoot, execute: (async () => {
      throw new Error("should not run");
    }) as any }));

    const server = await startServer(app);
    try {
      const response = await fetch(`${server.baseUrl}/api/fetch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configPath: "../nope.json" }),
      });
      assert.equal(response.status, 400);
      const json = (await response.json()) as any;
      assert.equal(json.ok, false);
      assert.match(String(json.error), /within the repository/i);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

