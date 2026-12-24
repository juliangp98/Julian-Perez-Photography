import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Runs one of this folder's scripts in a process of its own, with its input as
// JSON in the first argument, and gives back what it printed: JSON on its last
// line, since the site may log above it.
export async function runScript<T>(name: string, input: unknown = null): Promise<T> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", `tests/e2e/support/${name}.ts`, JSON.stringify(input)],
    { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 },
  );
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as T;
}
