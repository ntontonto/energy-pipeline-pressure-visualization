import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  executeCommand,
  executeCommandStreaming,
  ExecuteCommandError,
} from "../src/services/cli.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)), "..");

test("executeCommand captures stdout/stderr and exit code", async () => {
  const result = await executeCommand(
    "node",
    ["-e", "process.stdout.write('out'); process.stderr.write('err');"],
    { rejectOnNonZeroExit: true },
  );

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "out");
  assert.equal(result.stderr, "err");
});

test("executeCommand throws on non-zero exit by default", async () => {
  await assert.rejects(
    () => executeCommand("node", ["-e", "process.stderr.write('boom'); process.exit(2)"], {}),
    (error) => {
      assert.ok(error instanceof ExecuteCommandError);
      assert.equal(error.exitCode, 2);
      assert.match(error.stderr, /boom/);
      return true;
    },
  );
});

test("executeCommandStreaming forwards stdout/stderr chunks", async () => {
  const seen: string[] = [];

  const result = await executeCommandStreaming(
    "node",
    ["-e", "process.stdout.write('out'); process.stderr.write('err');"],
    {
      rejectOnNonZeroExit: true,
      onStdoutChunk: (chunk) => seen.push(`o:${chunk}`),
      onStderrChunk: (chunk) => seen.push(`e:${chunk}`),
    },
  );

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "out");
  assert.equal(result.stderr, "err");
  assert.deepEqual(seen.sort(), ["e:err", "o:out"]);
});

test("executeCommand('energy-viz', ['--help']) works", async () => {
  const result = await executeCommand("energy-viz", ["--help"], {
    cwd: repoRoot,
    timeoutMs: 10_000,
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /energy-viz/);
  assert.match(result.stdout, /Generate YouTube Shorts MP4/i);
});
