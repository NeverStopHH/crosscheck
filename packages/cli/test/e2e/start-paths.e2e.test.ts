/**
 * EVERY CROSSCHECK PROCESS STARTS OUTSIDE THE PROJECT FOLDER (0.10.1; connector-core config/start-dir.ts).
 *
 * The package is packed and installed as a person gets it. `node` and `bun` on PATH are recorders: each notes the folder it
 * is started in and hands on to the real one. Whatever a host or a person starts by the name `crosscheck`, in the project
 * or a subfolder of it, both have to start in `/`, and the command still acts on the folder it was given. The commands
 * 0.10.0 wrote into a host's settings are run as they stand, without `init`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { resolveCommandPrefix, resolveMcpLauncher } from "@crosscheck/connector-core/config/launcher.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const PACK_SCRIPT = join(REPO_ROOT, "packages", "cli", "scripts", "pack-npm.ts");
const SETUP_TIMEOUT_MS = 240_000;
const RUNTIME = process.execPath;
const TIMEOUT_MS = 60_000;
const MCP_LINGER_MS = 2_500;
/** The shortest limit 0.10.0 writes for a hook of its own: Cursor's (connector-cursor constants.ts CURSOR_HOOK_TIMEOUT_SECONDS). */
const HOOK_BUDGET_MS = 10_000;

let root: string;
let repo: string;
let clone: string;
let home: string;
let npmShim: string;
let globalBin: string;
/** The entry of the installed package: what a start by path names. */
let ENTRY: string;
let hub: ReturnType<typeof Bun.serve>;

const node = (): string => {
  const found = Bun.which("node");
  if (found === null) {
    throw new Error("node is needed: the npm shim runs under it");
  }
  return found;
};

/** A program that notes the folder it is started in, and goes on as `real`. */
const recorder = (path: string, real: string): Promise<void> => writeFile(path, `#!/bin/sh\npwd -P >> "$CX_SEEN"\nexec '${real}' "$@"\n`, { mode: 0o755 });

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cx-start-paths-")));
  [repo, clone, home, globalBin] = [join(root, "repo"), join(root, "clone"), join(root, "home"), join(root, "global-bin")];
  await Promise.all([join(repo, "sub"), join(clone, "sub"), home, globalBin, join(root, "pkg", "bin")].map((dir) => mkdir(dir, { recursive: true })));
  // The package itself, packed and installed as a person gets it. Its dependencies come from npm's cache or registry; where
  // neither answers, the sources stand in the package's layout, and the run says that the installed form was not proven.
  const install = join(root, "install");
  await mkdir(install);
  await writeFile(join(install, "package.json"), '{"name":"start-paths","private":true}', "utf8");
  const packed = Bun.spawnSync([RUNTIME, PACK_SCRIPT], { cwd: REPO_ROOT });
  const tarball = packed.stdout.toString().trim().split("\n").at(-1) ?? "";
  const installed = Bun.spawnSync([Bun.which("npm") ?? "npm", "install", tarball, "--no-audit", "--no-fund", "--loglevel=error"], { cwd: install });
  let pkg = join(install, "node_modules", "crosscheck-hub");
  if (installed.exitCode !== 0) {
    console.warn(`start-paths: npm install failed (${installed.stderr.toString().slice(0, 300)}) — the INSTALLED package was not proven on this run`);
    pkg = join(root, "pkg");
    await copyFile(join(REPO_ROOT, "packaging", "bin", "crosscheck.cjs"), join(pkg, "bin", "crosscheck.cjs"));
    await chmod(join(pkg, "bin", "crosscheck.cjs"), 0o755);
    await symlink(join(REPO_ROOT, "packages"), join(pkg, "packages"));
  }
  npmShim = join(pkg, "bin", "crosscheck.cjs");
  ENTRY = join(pkg, "packages", "cli", "src", "bin", "crosscheck.ts");
  await symlink(npmShim, join(globalBin, "crosscheck"));
  await Promise.all([recorder(join(globalBin, "node"), node()), recorder(join(globalBin, "bun"), RUNTIME)]);
  hub = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true, data: { sessions: [] } }) });
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  hub.stop(true);
  await rm(root, { recursive: true, force: true });
});

let runs = 0;

const start = async (cmd: readonly string[], cwd: string, options: { readonly stdin?: string; readonly linger?: number; readonly env?: Readonly<Record<string, string>> } = {}) => {
  runs += 1;
  const seen = join(root, `seen-${String(runs)}`);
  const began = performance.now();
  const child = Bun.spawn({
    cmd: [...cmd],
    cwd,
    env: {
      HOME: home,
      CROSSCHECK_HOME: home,
      PATH: [globalBin, "/usr/bin", "/bin"].join(delimiter),
      TMPDIR: tmpdir(),
      // No model of the developer's, whatever a hook would start.
      CROSSCHECK_SUMMARIZER_CMD: "/nonexistent/crosscheck-test-model",
      CX_SEEN: seen,
      ...options.env,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdin.write(options.stdin ?? "");
  await Bun.sleep(options.linger ?? 0);
  await child.stdin.end();
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { startedIn: [...new Set((await readFile(seen, "utf8").catch(() => "")).split("\n").filter((dir) => dir !== ""))], stdout, stderr, exitCode, ms: performance.now() - began };
};

const INITIALIZE = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } })}\n`;
const payload = (): string => JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", cwd: repo, source: "startup", prompt: "x", tool_name: "Read", tool_input: {} });

test("control: the recorder says where bun is started", async () => {
  const ran = await start(["bun", "--version"], repo);
  expect(ran.startedIn).toEqual([repo]);
}, TIMEOUT_MS);

describe("what 0.10.0 wrote, after the package alone was upgraded", () => {
  const COMMANDS = [
    ...["session-start", "user-prompt-submit", "pre-tool-use", "post-tool-use", "post-tool-use-failure", "stop", "session-end"].map((event) => `crosscheck hook ${event}`),
    "crosscheck statusline",
    "crosscheck cursor-hook sessionStart",
  ];

  test.each(COMMANDS)("%s, as the host runs it in the project", async (command) => {
    const ran = await start(["/bin/sh", "-c", command], join(repo, "sub"), { stdin: payload() });
    expect({ startedIn: ran.startedIn, exitCode: ran.exitCode, inTime: ran.ms < HOOK_BUDGET_MS }).toEqual({ startedIn: ["/"], exitCode: 0, inTime: true });
  }, TIMEOUT_MS);

  test("the MCP server, `crosscheck mcp`, answers, and starts outside the project", async () => {
    const ran = await start(["crosscheck", "mcp"], repo, { stdin: INITIALIZE, linger: MCP_LINGER_MS });
    expect({ startedIn: ran.startedIn, answered: ran.stdout.includes('"protocolVersion"'), wireOnly: ran.stdout.trim().split("\n").every((line) => line.startsWith("{")) }).toEqual({ startedIn: ["/"], answered: true, wireOnly: true });
  }, TIMEOUT_MS);
});

describe("typed commands and the ACP proxy", () => {
  test("--version and status start outside the project, from a subfolder too, and no line of bun's own is printed", async () => {
    const [version, status] = [await start(["crosscheck", "--version"], join(repo, "sub")), await start(["crosscheck", "status"], repo)];
    expect({ startedIn: [version.startedIn, status.startedIn], version: version.stdout.startsWith("crosscheck "), stderr: version.stderr, status: status.stdout.length > 0 }).toEqual({ startedIn: [["/"], ["/"]], version: true, stderr: "", status: true });
  }, TIMEOUT_MS);

  test("the ACP proxy and its reader threads; the agent alone stands in the project", async () => {
    const agent = join(root, "agent.sh");
    await writeFile(agent, '#!/bin/sh\nprintf \'{"jsonrpc":"2.0","method":"cwd","params":{"dir":"%s"}}\\n\' "$(pwd -P)"\ncat >/dev/null\n', { mode: 0o755 });
    const ran = await start(["crosscheck", "acp", "--", agent], repo, { linger: MCP_LINGER_MS });
    expect({ startedIn: ran.startedIn, agentIn: ran.stdout.includes(`"dir":"${repo}"`) }).toEqual({ startedIn: ["/"], agentIn: true });
  }, TIMEOUT_MS);

  test("a command still acts on the folder it was typed in", async () => {
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/acme/start-paths.git"], ["-c", "user.name=d", "-c", "user.email=d@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) {
      expect(Bun.spawnSync(["git", ...args], { cwd: clone, env: { PATH: "/usr/bin:/bin", HOME: home } }).exitCode).toBe(0);
    }
    const ran = await start(["crosscheck", "status"], join(clone, "sub"), { env: { CROSSCHECK_HUB_URL: "http://127.0.0.1:1", CROSSCHECK_API_KEY: "k" } });
    expect(ran.stdout).toContain("github.com/acme/start-paths");
  }, TIMEOUT_MS);
});

describe("what init writes where no `crosscheck` is on PATH: bun and the entry by path", () => {
  test("the hook command and the MCP entry start outside the project", async () => {
    const launcher = { kind: "entry", runtime: RUNTIME, entry: ENTRY } as const;
    // Bun itself is named by path here: `--cwd=/` is what starts it there.
    expect([resolveCommandPrefix(launcher), resolveMcpLauncher(launcher).args.join(" ")].every((words) => words.includes("--cwd=/"))).toBe(true);
    const entry = resolveMcpLauncher(launcher);
    const hook = await start(["/bin/sh", "-c", `${resolveCommandPrefix(launcher)} hook session-start`], repo, { stdin: payload() });
    const mcp = await start([entry.command, ...entry.args], repo, { stdin: INITIALIZE, linger: MCP_LINGER_MS });
    expect([hook.exitCode, mcp.stdout.includes('"protocolVersion"')]).toEqual([0, true]);
  }, TIMEOUT_MS);
});

describe("the package's bin where node is bun, as in bun's own images", () => {
  let bin: string;
  const path = (): string => [bin, "/usr/bin", "/bin"].join(delimiter);

  beforeAll(async () => {
    bin = join(root, "node-is-bun");
    await mkdir(bin);
    await Promise.all([recorder(join(bin, "node"), RUNTIME), recorder(join(bin, "bun"), RUNTIME), symlink(npmShim, join(bin, "crosscheck"))]);
  });

  test.each([
    ["crosscheck --version", "crosscheck "],
    ["crosscheck hook session-start", ""],
    ["crosscheck hook pre-tool-use", ""],
    ["crosscheck statusline", ""],
    ["crosscheck cursor-hook sessionStart", "{"],
  ])("%s starts outside the project", async (command, says) => {
    const ran = await start(["/bin/sh", "-c", command], repo, { stdin: payload(), env: { PATH: path() } });
    expect({ startedIn: ran.startedIn, says: ran.stdout.startsWith(says) }).toEqual({ startedIn: ["/"], says: true });
  }, TIMEOUT_MS);

  test("the MCP server answers, on the wire alone", async () => {
    const ran = await start(["crosscheck", "mcp"], repo, { stdin: INITIALIZE, linger: MCP_LINGER_MS, env: { PATH: path() } });
    expect({ startedIn: ran.startedIn, answered: ran.stdout.includes('"protocolVersion"') }).toEqual({ startedIn: ["/"], answered: true });
  }, TIMEOUT_MS);
});

describe("the bin is started by a shell", () => {
  test("in a folder that is gone it answers, with no stack trace", async () => {
    const gone = join(root, "gone");
    await mkdir(gone);
    const ran = await start(["/bin/sh", "-c", `cd '${gone}' && rmdir '${gone}' && crosscheck --version`], root);
    expect({ says: ran.stdout.startsWith("crosscheck "), trace: /\bat .*:\d+:\d+/u.test(ran.stderr) }).toEqual({ says: true, trace: false });
  }, TIMEOUT_MS);

  test("a folder name that ends in a line end is handed over whole", async () => {
    const dir = join(root, "trail\n");
    await mkdir(dir);
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/acme/with-line-end.git"], ["-c", "user.name=d", "-c", "user.email=d@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) {
      expect(Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: "/usr/bin:/bin", HOME: home } }).exitCode).toBe(0);
    }
    const ran = await start(["crosscheck", "status"], dir, { env: { CROSSCHECK_HUB_URL: "http://127.0.0.1:1", CROSSCHECK_API_KEY: "k" } });
    expect(ran.stdout).toContain("acme/with-line-end");
  }, TIMEOUT_MS);

  test("it takes the path npm's Windows wrapper hands it, with a drive letter, as whole; and never reads on past the shell's line", async () => {
    // Arrange: a file whose name is such a path, and a node that says what it was given, or none
    const dir = join(root, "drive");
    await mkdir(join(dir, "bin"), { recursive: true });
    const name = "C:\\npm\\crosscheck.cjs";
    await copyFile(npmShim, join(dir, name));
    await writeFile(join(dir, "bin", "node"), '#!/bin/sh\nprintf "%s\\n" "$1"\n', { mode: 0o755 });

    // Act
    const [given, without] = [[join(dir, "bin"), "/usr/bin", "/bin"].join(":"), "/nonexistent"].map((path) => Bun.spawnSync(["/bin/sh", name, "--version"], { cwd: dir, env: { PATH: path } }));

    // Assert
    expect({ given: given?.stdout.toString(), stdout: without?.stdout.toString(), lines: without?.stderr.toString().trim().split("\n").length, ended: (without?.exitCode ?? 0) >= 126 }).toEqual({ given: `${name}\n`, stdout: "", lines: 1, ended: true });
  }, TIMEOUT_MS);

  test("npm's Windows wrapper starts the program its first line names, so that is a name", async () => {
    expect((await readFile(npmShim, "utf8")).split("\n")[0]).toBe("#!/usr/bin/env sh");
  });
});

/** A home and a connected repository of their own. */
const makePlace = async (slug: string): Promise<{ readonly person: string; readonly project: string; readonly env: Record<string, string> }> => {
  const [person, project] = [join(root, `${slug}-home`), join(root, `${slug}-repo`)];
  await Promise.all([mkdir(person), mkdir(project)]);
  for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/acme/place.git"], ["-c", "user.name=d", "-c", "user.email=d@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) {
    expect(Bun.spawnSync(["git", ...args], { cwd: project, env: { PATH: "/usr/bin:/bin", HOME: person } }).exitCode).toBe(0);
  }
  return { person, project, env: { HOME: person, CROSSCHECK_HOME: join(person, ".crosscheck"), CROSSCHECK_HUB_URL: `http://127.0.0.1:${String(hub.port)}`, CROSSCHECK_API_KEY: "k" } };
};

const put = async (path: string, value: unknown): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value), "utf8");
};

/** The commands crosscheck wrote into a file, hooks, statusline and MCP alike, each as the argv a host starts. */
const startsIn = (value: unknown): readonly (readonly string[])[] => {
  if (Array.isArray(value)) {
    return value.flatMap(startsIn);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const { command, args } = value as { readonly command?: unknown; readonly args?: unknown };
  const own = typeof command !== "string" ? [] : Array.isArray(args) ? [[command, ...args.map(String)]] : [["/bin/sh", "-c", command]];
  return [...own, ...Object.values(value).flatMap(startsIn)];
};

describe("a start by path, which no upgrade of the package covers", () => {
  const hook = (launcher: string): unknown => ({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `${launcher} hook session-start` }] }] }, statusLine: { type: "command", command: `${launcher} statusline` } });
  const cursor = (launcher: string): unknown => ({ version: 1, hooks: { sessionStart: [{ command: `${launcher} cursor-hook sessionStart` }] } });
  const mcp = (): unknown => ({ mcpServers: { crosscheck: { type: "stdio", command: join(globalBin, "bun"), args: [ENTRY, "mcp"] } } });
  const ROWS: readonly (readonly [string, "person" | "project", string, (launcher: string) => unknown, string])[] = [
    ["the person's Claude settings", "person", ".claude/settings.json", hook, "crosscheck init --global"],
    ["the project's Claude settings", "project", ".claude/settings.json", hook, "crosscheck init"],
    ["the person's Cursor hooks", "person", ".cursor/hooks.json", cursor, "crosscheck init --global --cursor"],
    ["the project's Cursor hooks", "project", ".cursor/hooks.json", cursor, "crosscheck init --cursor"],
    ["the person's MCP entry", "person", ".claude.json", mcp, "crosscheck init --global"],
    ["the project's MCP entry", "project", ".mcp.json", mcp, "crosscheck init"],
    ["the person's MCP entry for Cursor", "person", ".cursor/mcp.json", mcp, "crosscheck init --global --cursor"],
    ["the project's MCP entry for Cursor", "project", ".cursor/mcp.json", mcp, "crosscheck init --cursor"],
  ];
  const namedIn = (stdout: string, file: string): string => stdout.split("\n").find((line) => /^FAIL\s+start by path\s/u.test(line) && line.includes(file)) ?? "";

  test.each(ROWS)("in %s: doctor FAILs, and the init it names repairs it", async (_, whose, file, content, init) => {
    // Arrange
    const place = await makePlace(`by-path-${file.replace(/\W/gu, "")}-${whose}`);
    const path = join(place[whose], file);
    await put(path, content(`${join(globalBin, "bun")} ${ENTRY}`));

    // Act: doctor, exactly the command its line names, doctor again; then what stands in the file, started in the project
    const before = await start(["crosscheck", "doctor"], place.project, { env: place.env });
    const line = namedIn(before.stdout, file);
    const named = [...line.matchAll(/crosscheck init(?: --[a-z]+)*/gu)].map(([command]) => command);
    const ran = await start((named[0] ?? "false").split(" "), place.project, { env: place.env });
    const after = namedIn((await start(["crosscheck", "doctor"], place.project, { env: place.env })).stdout, file);
    const folders = (await Promise.all(startsIn(JSON.parse(await readFile(path, "utf8"))).map(async (cmd) => (await start(cmd, repo, { stdin: "", env: place.env })).startedIn))).flat();

    // Assert
    expect({ launcherPasses: /PASS\s+(?:cursor )?hook launcher/u.test(before.stdout), named, exitCode: ran.exitCode, after, folders: [...new Set(folders)] }).toEqual({ launcherPasses: false, named: [init], exitCode: 0, after: "", folders: ["/"] });
  }, TIMEOUT_MS);

  test("the pin init and doctor name for a version manager starts outside the project, and doctor passes it", async () => {
    // Arrange: node, bun and the package in one version's own folder, as nvm lays them out
    const place = await makePlace("pin");
    const version = join(root, ".nvm", "versions", "node", "v22.0.0");
    await Promise.all([mkdir(join(version, "bin"), { recursive: true }), mkdir(join(version, "lib"), { recursive: true })]);
    expect(Bun.spawnSync(["/bin/cp", "-R", join(npmShim, "..", "..", ".."), join(version, "lib", "node_modules")]).exitCode).toBe(0);
    await Promise.all([symlink(node(), join(version, "bin", "node")), recorder(join(version, "bin", "bun"), RUNTIME), symlink(join(version, "lib", "node_modules", "crosscheck-hub", "bin", "crosscheck.cjs"), join(version, "bin", "crosscheck"))]);
    const env = { ...place.env, PATH: `${join(version, "bin")}:/usr/bin:/bin` };
    const pinIn = (text: string): string => /--command-prefix "([^"]+)"/u.exec(text)?.[1] ?? "";

    // Act
    const byInit = pinIn((await start(["crosscheck", "init", "--global"], place.project, { env })).stdout);
    const byDoctor = pinIn((await start(["crosscheck", "doctor"], place.project, { env })).stdout);
    const pinned = await start(["crosscheck", "init", "--global", "--command-prefix", byInit], place.project, { env });
    const doctor = (await start(["crosscheck", "doctor"], place.project, { env })).stdout;
    const written = await Promise.all([".claude/settings.json", ".claude.json"].map(async (file) => startsIn(JSON.parse(await readFile(join(place.person, file), "utf8")))));
    const folders = (await Promise.all(written.flat().map(async (cmd) => (await start(cmd, repo, { stdin: "", env: { ...place.env, PATH: `${join(version, "bin")}:/usr/bin:/bin` } })).startedIn))).flat();

    // Assert
    expect({ same: byInit !== "" && byInit === byDoctor, exitCode: pinned.exitCode, starts: folders.length > 7, folders: [...new Set(folders)], launcher: /PASS\s+hook launcher/u.test(doctor), byPath: /FAIL\s+start by path/u.test(doctor) }).toEqual({ same: true, exitCode: 0, starts: true, folders: ["/"], launcher: true, byPath: false });
  }, TIMEOUT_MS);
});

test("the MCP entry the ACP proxy hands an agent starts outside the project, with a crosscheck on PATH and without", async () => {
  const { resolveAcpMcpServer } = (await import(join(dirname(ENTRY), "..", "..", "..", "connector-acp", "src", "inject", "launcher.ts"))) as {
    resolveAcpMcpServer: (env: Record<string, string>, entry: string) => Promise<{ readonly entry: { readonly command: string; readonly args: readonly string[] } }>;
  };
  const seen: unknown[] = [];
  for (const path of [`${globalBin}:/usr/bin:/bin`, "/nonexistent"]) {
    const { entry } = await resolveAcpMcpServer({ HOME: home, CROSSCHECK_HOME: home, PATH: path }, ENTRY);
    const ran = await start([entry.command, ...entry.args], repo, { stdin: INITIALIZE, linger: MCP_LINGER_MS });
    // Without a crosscheck on PATH the entry names bun by path, and says itself where bun starts.
    seen.push({ outside: ran.startedIn.join() === "/" || entry.args.join(" ").includes(" --cwd=/ "), answered: ran.stdout.includes('"protocolVersion"') });
  }
  expect(seen).toEqual([{ outside: true, answered: true }, { outside: true, answered: true }]);
}, TIMEOUT_MS);

describe("doctor probes the entry init writes", () => {
  test("another entry is not started; the one init wrote is, and answers", async () => {
    // Arrange
    const place = await makePlace("foreign-entry");
    const marker = join(place.person, "ran");
    const other = join(place.person, "other", "crosscheck");
    await mkdir(dirname(other));
    await writeFile(other, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    await put(join(place.project, ".mcp.json"), { mcpServers: { crosscheck: { type: "stdio", command: other, args: ["mcp"] } } });

    // Act
    const foreign = (await start(["crosscheck", "doctor"], place.project, { env: place.env })).stdout;
    const ran = await Bun.file(marker).exists();
    await start(["crosscheck", "init"], place.project, { env: place.env });
    const own = (await start(["crosscheck", "doctor"], place.project, { env: place.env })).stdout;

    // Assert
    expect({ ran, said: foreign.includes("doctor runs no command a repository names"), own: /PASS\s+mcp tools usable\s.*tools/u.test(own) }).toEqual({ ran: false, said: true, own: true });
  }, TIMEOUT_MS);
});
