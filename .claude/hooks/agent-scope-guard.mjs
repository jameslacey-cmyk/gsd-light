#!/usr/bin/env node
// agent-scope-guard.mjs - PreToolUse hook that bounds one subagent's tools.
//
// Wired from an agent's own frontmatter, never from settings.json. It ships in
// .claude/hooks/ so that copying .claude/ into a project brings it along with
// the agents that call it:
//
//   hooks:
//     PreToolUse:
//       - matcher: "Write|Edit|MultiEdit|NotebookEdit"
//         hooks:
//           - type: command
//             command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/agent-scope-guard.mjs" planning || exit 2'
//
// Modes:
//   planning  Write/Edit/MultiEdit/NotebookEdit only inside <cwd>/.planning/
//             (gsd-planner). Other tools pass.
//   tests     Bash only for a bare test-runner command, optionally ending in
//             2>&1: no cd, chaining, pipes, redirects or substitution
//             (gsd-verifier). Other tools pass.
//
// It only ever refuses. A call it lets through still meets the session's normal
// permission rules and other hooks, so it narrows an agent and never widens
// one. Anything it cannot read is refused, and the `|| exit 2` in the hook
// command turns a missing or crashing script, or a missing `node`, into a
// block too.
//
// Why a hook and not a pattern in `tools:`: Claude Code 2.1.172 reduces
// `Write(.planning/**)` and `Bash(npm test:*)` in agent frontmatter to the bare
// tool name, so those patterns scoped nothing (measured 2026-12-18). Tests:
// hooks/test-agent-scope-guard.mjs.

import path from "node:path";

const RUNNER = /^(npm (run )?test|pnpm (run )?test|yarn test|pytest|python -m pytest|go test|cargo test|dotnet test|mvn test|\.\/gradlew test)(\s|$)/;
const SHELL_OPERATORS = /[;&|<>`$\n\r]/;

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `agent-scope-guard: ${reason}`,
    },
  }));
  process.exit(0);
}

function pass() {
  process.exit(0);
}

function planning(e) {
  if (!/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(e.tool_name)) return pass();
  const input = e.tool_input || {};
  const target = input.file_path || input.notebook_path;
  if (!target || !e.cwd) return deny(`${e.tool_name} refused: no path or no session directory to judge it against.`);
  const rel = path.relative(path.resolve(e.cwd, ".planning"), path.resolve(e.cwd, target));
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return pass();
  return deny(`this agent may write only inside .planning/ under the project root. Refused: ${target}`);
}

function tests(e) {
  if (e.tool_name !== "Bash") return pass();
  const command = String((e.tool_input || {}).command || "").trim();
  const bare = command.replace(/\s+2>&1\s*$/, "");
  if (RUNNER.test(bare) && !SHELL_OPERATORS.test(bare)) return pass();
  return deny("this agent may run only a bare test-runner command from the project root "
    + "(npm test, npm run test, pnpm test, yarn test, pytest, python -m pytest, go test, "
    + "cargo test, dotnet test, mvn test, ./gradlew test), optionally ending in 2>&1. "
    + `No cd, chaining, pipes, redirects or substitution. Refused: ${command}`);
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { raw += d; });
process.stdin.on("end", () => {
  let e;
  try { e = JSON.parse(raw); } catch { return deny("unreadable hook input; refusing."); }
  if (!e || typeof e !== "object") return deny("unreadable hook input; refusing.");
  const mode = process.argv[2];
  if (mode === "planning") return planning(e);
  if (mode === "tests") return tests(e);
  return deny(`unknown mode "${mode}"; refusing.`);
});
