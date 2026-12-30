#!/usr/bin/env sh
':' //; d=$(pwd -P 2>/dev/null; printf .); d=${d%??}; case $d in /*) ;; *) d=/ ;; esac; case $0 in /*|?:*) f=$0 ;; *) f=$d/$0 ;; esac; cd / && exec node "$f" "--started-in=$d" "$@"; exit 126
"use strict";
/*
 * The published `crosscheck` bin, read twice. A SHELL READS THE SECOND LINE
 * AND NO MORE (to JavaScript that line is a string and a comment): it goes to
 * `/`, hands the folder it was started in over as the first argument, and
 * starts node on this same file, outside the project, whatever `node` is on
 * this machine: Node, or Bun under that name, as in Bun's own container images
 * and under bunx. The dot keeps a line end at the end of a folder's name, which
 * `$(...)` drops. `sh` by name, not by path: npm's Windows wrapper starts the
 * program this line names, with a path that begins with a drive letter.
 *
 * The rest is a plain-CommonJS launcher any Node >= 18 can run; the real CLI is
 * TypeScript that only Bun executes. Three paths, in order:
 *
 *   1. Already under Bun (`bunx --bun crosscheck-hub`, or bun ran this file):
 *      start the TS entry in a bun of its own all the same, that very bun.
 *   2. Under Node with bun findable (PATH, then ~/.bun/bin — the default
 *      install location, which login-shell-less environments omit from PATH):
 *      re-exec the TS entry under bun, stdio inherited, signals forwarded.
 *      Bun is spawned DIRECTLY — a failed spawn falls through to the next
 *      location — because a separate `bun --version` pre-probe would add a
 *      whole process launch to every hook invocation through this shim.
 *   3. Under Node with no bun anywhere: ONE clear install instruction on
 *      stderr and exit 1 — never a stack trace.
 *
 * No TypeScript, no Bun APIs, no dependencies in this file — it must run
 * exactly where nothing else of ours can. Proven end-to-end (all three paths)
 * by packages/cli/test/e2e/npm-package.e2e.test.ts.
 */
const path = require("node:path");

const ENTRY = path.join(
  __dirname,
  "..",
  "packages",
  "cli",
  "src",
  "bin",
  "crosscheck.ts",
);

/* BSD sysexits EX_SOFTWARE: an internal failure that is not the child's. */
const EXIT_INTERNAL = 70;

/*
 * BUN IS STARTED OUTSIDE THE PROJECT (0.10.1; connector-core config/start-dir.ts),
 * so that no project file influences it: in `/`, with the folder as the entry's
 * first argument. The second line hands it over; only a person who starts this
 * file with node does not, and a folder that is gone is answered with `/`.
 */
const START_DIR = "/";
const FOLDER_FLAG = "--started-in=";
const cwdOrRoot = function () {
  try {
    return process.cwd();
  } catch (_) {
    return START_DIR;
  }
};
const isHandedOver = (process.argv[2] || "").indexOf(FOLDER_FLAG) === 0;
const FOLDER_ARG = isHandedOver ? process.argv[2] : FOLDER_FLAG + cwdOrRoot();
const COMMAND_ARGS = process.argv.slice(isHandedOver ? 3 : 2);

{
  const { spawn } = require("node:child_process");
  const { homedir } = require("node:os");

  const CANDIDATES = (process.versions.bun === undefined ? [] : [process.execPath]).concat([
    "bun",
    path.join(homedir(), ".bun", "bin", "bun"),
  ]);

  /*
   * Forward what a terminal or supervisor sends, so killing the npx wrapper
   * kills the hub instead of orphaning it. The exit codes are the shell
   * convention 128 + signal number, applied when the CHILD dies by signal.
   */
  const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
  let child = null;
  for (const signal of Object.keys(SIGNAL_EXIT_CODES)) {
    process.on(signal, function () {
      if (child !== null) {
        child.kill(signal);
      }
    });
  }

  /* A spawn error meaning "this candidate is not runnable here, try the next". */
  const RETRIABLE_SPAWN_ERRORS = ["ENOENT", "ENOTDIR", "EACCES"];

  const startWith = function (index) {
    if (index >= CANDIDATES.length) {
      console.error(
        "crosscheck runs on the Bun runtime (https://bun.sh) — the hub, the " +
          "hooks and the MCP server all use it — and bun was not found on " +
          "this machine.",
      );
      console.error("Install it, then re-run the same command:");
      console.error("  curl -fsSL https://bun.sh/install | bash");
      process.exit(1);
    }
    const current = spawn(
      CANDIDATES[index],
      ["--cwd=" + START_DIR, ENTRY, FOLDER_ARG].concat(COMMAND_ARGS),
      { stdio: "inherit", cwd: START_DIR },
    );
    child = current;
    let retried = false;
    current.on("error", function (error) {
      if (RETRIABLE_SPAWN_ERRORS.indexOf(error.code) !== -1) {
        retried = true;
        startWith(index + 1);
        return;
      }
      console.error("crosscheck failed to start bun: " + error.message);
      process.exit(EXIT_INTERNAL);
    });
    current.on("exit", function (code, signal) {
      /* A failed spawn can emit both `error` and `exit`; `error` already
       * moved on to the next candidate, so this event is not an answer. */
      if (retried) {
        return;
      }
      process.exit(
        code !== null ? code : SIGNAL_EXIT_CODES[signal] || EXIT_INTERNAL,
      );
    });
  };
  startWith(0);
}
