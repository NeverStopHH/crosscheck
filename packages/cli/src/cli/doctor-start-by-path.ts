/**
 * A START BY PATH, NAMED WITH THE INIT THAT RENEWS IT (0.10.1). 0.10.0 wrote `<bun> <entry>` where no `crosscheck` was on
 * PATH, and init's note for version managers asked for it. An upgrade of the package does not change such a start: bun
 * runs in the project before any line of the package. Eight files can hold one, and each has its own init: `init --global`
 * leaves `~/.cursor` as it is, and `init` a project's `.cursor`.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { isOwnedMcpEntry, isStartByPath } from "@crosscheck/connector-core/config/mcp-config.ts";
import { readJsonOrNull } from "@crosscheck/connector-core/config/paths.ts";
import type { Env } from "@crosscheck/connector-core/config/paths.ts";
import { MCP_CONFIG_FILE, MCP_SERVER_KEY } from "@crosscheck/connector-core/constants.ts";
import { claudeUserMcpPath, claudeUserSettingsPath } from "@crosscheck/connector-claude";

interface StartFile {
  readonly path: string;
  readonly init: string;
}

const filesOf = (repoRoot: string | null, env: Env): readonly StartFile[] => {
  const personCursor = join(env["HOME"] ?? homedir(), ".cursor");
  return [
    ...(repoRoot === null
      ? []
      : [
          { path: join(repoRoot, ".claude", "settings.json"), init: "crosscheck init" },
          { path: join(repoRoot, MCP_CONFIG_FILE), init: "crosscheck init" },
          { path: join(repoRoot, ".cursor", "hooks.json"), init: "crosscheck init --cursor" },
          { path: join(repoRoot, ".cursor", "mcp.json"), init: "crosscheck init --cursor" },
        ]),
    { path: claudeUserSettingsPath(env), init: "crosscheck init --global" },
    { path: claudeUserMcpPath(env), init: "crosscheck init --global" },
    { path: join(personCursor, "hooks.json"), init: "crosscheck init --global --cursor" },
    { path: join(personCursor, "mcp.json"), init: "crosscheck init --global --cursor" },
  ];
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a hook, a statusline or the crosscheck server in this parsed file starts bun by path. */
const holdsStartByPath = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.some(holdsStartByPath);
  }
  if (!isRecord(value)) {
    return false;
  }
  const command = value["command"];
  const args = value["args"];
  if (typeof command === "string" && !Array.isArray(args) && /crosscheck/.test(command) && /\s(?:hook|cursor-hook|statusline)\b/.test(command) && isStartByPath(command)) {
    return true;
  }
  return Object.entries(value).some(([key, inner]) =>
    key === MCP_SERVER_KEY && isOwnedMcpEntry(inner) && isRecord(inner)
      ? isStartByPath([inner["command"], ...(Array.isArray(inner["args"]) ? inner["args"] : [])].join("\n"))
      : holdsStartByPath(inner),
  );
};

/** One detail per file that holds such a start; empty where none does. */
export const startsByPath = async (repoRoot: string | null, env: Env): Promise<readonly string[]> => {
  const found = await Promise.all(filesOf(repoRoot, env).map(async (file) => ({ file, holds: holdsStartByPath(await readJsonOrNull(file.path)) })));
  return found
    .filter((entry) => entry.holds)
    .map(({ file }) => `${file.path} starts bun on crosscheck's file by path, inside the project, and an upgrade alone does not change that — renew it: run ${file.init}`);
};
