/**
 * EVERY CROSSCHECK PROCESS STARTS OUTSIDE THE PROJECT FOLDER (0.10.1), so that no project file influences it. A host starts
 * hooks, the statusline and the MCP server in the project; the work needs the folder's name, not to stand in it.
 *
 * So bun is started in `/` (packaging/bin/crosscheck.cjs, config/launcher.ts), and the folder goes along as the entry's
 * first argument. The entry's FIRST IMPORT (leave-start-dir.ts) takes it out before anything reads the arguments. A bun
 * started some other way leaves its folder there too, for its children and Workers. Code asks
 * `startDir()`, never `process.cwd()`; only a command a person types goes back there.
 */

/** Bun's flag that starts it in `/`. */
export const START_DIR_FLAG = "--cwd=/";

/** How a start from `/` hands the folder over. */
export const STARTED_IN_ARG = "--started-in=";

let startedIn: string | null = null;

/** The folder this process was started for: the person's, or the host's project. */
export const startDir = (): string => startedIn ?? process.cwd();

/** Run once, by the entry's first import: the folder from the argument, else where the process stands; then `/`. */
export const leaveStartDir = (): void => {
  const given = process.argv[2];
  if (given?.startsWith(STARTED_IN_ARG) === true) {
    process.argv.splice(2, 1);
    startedIn = given.slice(STARTED_IN_ARG.length);
  } else {
    startedIn = process.cwd();
  }
  if (process.cwd() !== "/") {
    process.chdir("/");
  }
};

/** Back into it, for a typed command alone: a relative path in its arguments means that folder. */
export const enterStartDir = (): void => {
  process.chdir(startDir());
};
