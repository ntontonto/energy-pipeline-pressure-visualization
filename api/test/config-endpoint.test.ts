import test from "node:test";
import assert from "node:assert/strict";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/server.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)), "..");

async function startServer() {
  const app = createApp();
  const server = app.listen(0);
  await new Promise<void>((resolvePromise) => server.once("listening", () => resolvePromise()));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = (address as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

test("GET /api/config returns config JSON", async (t) => {
  const originalConfigPath = process.env.CONFIG_PATH;
  t.after(() => {
    if (originalConfigPath === undefined) delete process.env.CONFIG_PATH;
    else process.env.CONFIG_PATH = originalConfigPath;
  });

  process.env.CONFIG_PATH = resolve(repoRoot, "config.json");

  const { server, url } = await startServer();
  t.after(() => server.close());

  const response = await fetch(`${url}/api/config`);
  assert.equal(response.status, 200);

  const body = await response.json();
  const expected = JSON.parse(await readFile(process.env.CONFIG_PATH, "utf8")) as unknown;
  assert.deepEqual(body, expected);
});

test("GET /api/config returns 404 when config file does not exist", async (t) => {
  const originalConfigPath = process.env.CONFIG_PATH;
  t.after(() => {
    if (originalConfigPath === undefined) delete process.env.CONFIG_PATH;
    else process.env.CONFIG_PATH = originalConfigPath;
  });

  process.env.CONFIG_PATH = resolve(repoRoot, "this-file-should-not-exist.config.json");

  const { server, url } = await startServer();
  t.after(() => server.close());

  const response = await fetch(`${url}/api/config`);
  assert.equal(response.status, 404);
  const body = (await response.json()) as { error?: { code?: string } };
  assert.equal(body.error?.code, "CONFIG_NOT_FOUND");
});

test("GET /api/config returns 500 when config JSON is invalid", async (t) => {
  const originalConfigPath = process.env.CONFIG_PATH;
  t.after(() => {
    if (originalConfigPath === undefined) delete process.env.CONFIG_PATH;
    else process.env.CONFIG_PATH = originalConfigPath;
  });

  const { server, url } = await startServer();
  t.after(() => server.close());

  const invalidJsonPath = resolve(repoRoot, "tmp.invalid.config.json");
  t.after(async () => {
    try {
      await unlink(invalidJsonPath);
    } catch {
    }
  });

  await writeFile(invalidJsonPath, "{", "utf8");
  process.env.CONFIG_PATH = invalidJsonPath;

  const response = await fetch(`${url}/api/config`);
  assert.equal(response.status, 500);
  const body = (await response.json()) as { error?: { code?: string } };
  assert.equal(body.error?.code, "CONFIG_PARSE_ERROR");
});
