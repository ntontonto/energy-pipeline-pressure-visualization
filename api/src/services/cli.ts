import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

export type ExecuteCommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
};

export type ExecuteCommandOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  rejectOnNonZeroExit?: boolean;
  stdin?: string;
};

export type ExecuteCommandStreamingOptions = ExecuteCommandOptions & {
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
};

export class ExecuteCommandError extends Error {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode?: number;
  readonly signal?: NodeJS.Signals | null;

  constructor(
    message: string,
    details: {
      command: string;
      args: readonly string[];
      cwd: string;
      stdout: string;
      stderr: string;
      exitCode?: number;
      signal?: NodeJS.Signals | null;
      cause?: unknown;
    },
  ) {
    super(message, { cause: details.cause });
    this.name = "ExecuteCommandError";
    this.command = details.command;
    this.args = details.args;
    this.cwd = details.cwd;
    this.stdout = details.stdout;
    this.stderr = details.stderr;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
  }
}

type ResolvedCommand = { command: string; argsPrefix: string[] };

export async function executeCommand(
  command: string,
  args: readonly string[],
  options: ExecuteCommandOptions = {},
): Promise<ExecuteCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const rejectOnNonZeroExit = options.rejectOnNonZeroExit ?? true;

  let resolved: ResolvedCommand = { command, argsPrefix: [] };

  try {
    return await runOnce(resolved, args, { ...options, cwd, rejectOnNonZeroExit });
  } catch (error) {
    if (!isENOENT(error)) throw error;
  }

  resolved = resolveFallbackCommand(command, cwd);
  return await runOnce(resolved, args, { ...options, cwd, rejectOnNonZeroExit });
}

export async function executeCommandStreaming(
  command: string,
  args: readonly string[],
  options: ExecuteCommandStreamingOptions = {},
): Promise<ExecuteCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const rejectOnNonZeroExit = options.rejectOnNonZeroExit ?? true;

  let resolved: ResolvedCommand = { command, argsPrefix: [] };

  try {
    return await runOnceStreaming(resolved, args, {
      ...options,
      cwd,
      rejectOnNonZeroExit,
    });
  } catch (error) {
    if (!isENOENT(error)) throw error;
  }

  resolved = resolveFallbackCommand(command, cwd);
  return await runOnceStreaming(resolved, args, { ...options, cwd, rejectOnNonZeroExit });
}

function runOnce(
  resolved: ResolvedCommand,
  args: readonly string[],
  options: Required<Pick<ExecuteCommandOptions, "cwd" | "rejectOnNonZeroExit">> &
    ExecuteCommandOptions,
): Promise<ExecuteCommandResult> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  const child = spawn(resolved.command, [...resolved.argsPrefix, ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: "pipe",
    windowsHide: true,
  });

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");

  child.stdout?.on("data", (chunk: string) => stdoutChunks.push(chunk));
  child.stderr?.on("data", (chunk: string) => stderrChunks.push(chunk));

  if (typeof options.stdin === "string") {
    child.stdin?.write(options.stdin);
    child.stdin?.end();
  }

  let timeoutId: NodeJS.Timeout | undefined;
  if (typeof options.timeoutMs === "number") {
    timeoutId = setTimeout(() => {
      child.kill("SIGTERM");
    }, options.timeoutMs);
  }

  return new Promise((resolvePromise, rejectPromise) => {
    child.on("error", (spawnError) => {
      if (timeoutId) clearTimeout(timeoutId);
      rejectPromise(
        new ExecuteCommandError(`Failed to spawn: ${resolved.command}`, {
          command: resolved.command,
          args: [...resolved.argsPrefix, ...args],
          cwd: options.cwd,
          stdout: stdoutChunks.join(""),
          stderr: stderrChunks.join(""),
          cause: spawnError,
        }),
      );
    });

    child.on("close", (exitCode, signal) => {
      if (timeoutId) clearTimeout(timeoutId);
      const result: ExecuteCommandResult = {
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join(""),
        exitCode: exitCode ?? -1,
        signal,
      };

      if (options.rejectOnNonZeroExit && result.exitCode !== 0) {
        rejectPromise(
          new ExecuteCommandError(
            `Command failed with exit code ${result.exitCode}: ${resolved.command}`,
            {
              command: resolved.command,
              args: [...resolved.argsPrefix, ...args],
              cwd: options.cwd,
              stdout: result.stdout,
              stderr: result.stderr,
              exitCode: result.exitCode,
              signal: result.signal,
            },
          ),
        );
        return;
      }

      resolvePromise(result);
    });
  });
}

function runOnceStreaming(
  resolved: ResolvedCommand,
  args: readonly string[],
  options: Required<Pick<ExecuteCommandStreamingOptions, "cwd" | "rejectOnNonZeroExit">> &
    ExecuteCommandStreamingOptions,
): Promise<ExecuteCommandResult> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  const child = spawn(resolved.command, [...resolved.argsPrefix, ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: "pipe",
    windowsHide: true,
  });

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");

  child.stdout?.on("data", (chunk: string) => {
    stdoutChunks.push(chunk);
    options.onStdoutChunk?.(chunk);
  });
  child.stderr?.on("data", (chunk: string) => {
    stderrChunks.push(chunk);
    options.onStderrChunk?.(chunk);
  });

  if (typeof options.stdin === "string") {
    child.stdin?.write(options.stdin);
    child.stdin?.end();
  }

  let timeoutId: NodeJS.Timeout | undefined;
  if (typeof options.timeoutMs === "number") {
    timeoutId = setTimeout(() => {
      child.kill("SIGTERM");
    }, options.timeoutMs);
  }

  return new Promise((resolvePromise, rejectPromise) => {
    child.on("error", (spawnError) => {
      if (timeoutId) clearTimeout(timeoutId);
      rejectPromise(
        new ExecuteCommandError(`Failed to spawn: ${resolved.command}`, {
          command: resolved.command,
          args: [...resolved.argsPrefix, ...args],
          cwd: options.cwd,
          stdout: stdoutChunks.join(""),
          stderr: stderrChunks.join(""),
          cause: spawnError,
        }),
      );
    });

    child.on("close", (exitCode, signal) => {
      if (timeoutId) clearTimeout(timeoutId);
      const result: ExecuteCommandResult = {
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join(""),
        exitCode: exitCode ?? -1,
        signal,
      };

      if (options.rejectOnNonZeroExit && result.exitCode !== 0) {
        rejectPromise(
          new ExecuteCommandError(
            `Command failed with exit code ${result.exitCode}: ${resolved.command}`,
            {
              command: resolved.command,
              args: [...resolved.argsPrefix, ...args],
              cwd: options.cwd,
              stdout: result.stdout,
              stderr: result.stderr,
              exitCode: result.exitCode,
              signal: result.signal,
            },
          ),
        );
        return;
      }

      resolvePromise(result);
    });
  });
}

function resolveFallbackCommand(command: string, cwd: string): ResolvedCommand {
  if (command.includes(sep) || command.startsWith(".")) {
    return { command, argsPrefix: [] };
  }

  const nodeModulesBin = findUp(cwd, (dir) => {
    const candidate = resolve(dir, "node_modules", ".bin", command);
    return existsSync(candidate) ? candidate : null;
  });
  if (nodeModulesBin) return { command: nodeModulesBin, argsPrefix: [] };

  const fromPackageBin = findUp(cwd, (dir) => {
    const packageJsonPath = resolve(dir, "package.json");
    if (!existsSync(packageJsonPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
        name?: unknown;
        bin?: unknown;
      };
      const binValue = pickBinPath(parsed, command);
      if (!binValue) return null;

      const builtEntry = resolve(dir, binValue);
      if (existsSync(builtEntry)) {
        return { command: process.execPath, argsPrefix: [builtEntry] };
      }

      const sourceEntry = resolve(dir, "src", "cli.ts");
      const tsxBin =
        existsSync(resolve(dir, "node_modules", ".bin", "tsx")) ?
          resolve(dir, "node_modules", ".bin", "tsx")
        : null;
      if (tsxBin && existsSync(sourceEntry)) {
        return { command: tsxBin, argsPrefix: [sourceEntry] };
      }
    } catch {
      return null;
    }
    return null;
  });

  if (fromPackageBin) return fromPackageBin;

  return { command, argsPrefix: [] };
}

function pickBinPath(
  pkg: { name?: unknown; bin?: unknown },
  command: string,
): string | null {
  if (!pkg.bin) return null;
  if (typeof pkg.bin === "string") {
    return typeof pkg.name === "string" && pkg.name === command ? pkg.bin : null;
  }
  if (typeof pkg.bin === "object" && pkg.bin !== null) {
    const value = (pkg.bin as Record<string, unknown>)[command];
    return typeof value === "string" ? value : null;
  }
  return null;
}

function findUp<T>(startDir: string, fn: (dir: string) => T | null): T | null {
  let dir = resolve(startDir);
  while (true) {
    const result = fn(dir);
    if (result !== null) return result;
    const parent = resolve(dir, "..");
    if (parent === dir) return null;
    dir = parent;
  }
}

function isENOENT(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "cause" in error &&
    typeof (error as { cause?: unknown }).cause === "object" &&
    (error as { cause?: { code?: unknown } }).cause?.code === "ENOENT"
  );
}
