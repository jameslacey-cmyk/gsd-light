#!/usr/bin/env node
/**
 * test-agent-scope-guard.mjs - regression suite for .claude/hooks/agent-scope-guard.mjs
 *
 * Why it exists: gsd-planner used to declare `tools: Read, Write(.planning/**)`
 * and gsd-verifier only `Bash(npm test:*)`-style patterns, and both called
 * those boundaries. Measured 2026-12-18 on Claude Code 2.1.172 (headless
 * claude -p, one scratch project per permission mode, attribution from the
 * subagent transcripts): a pattern in an agent's `tools:` line is reduced to
 * the bare tool name. Under acceptEdits, auto, and default with a session-wide
 * allow, the planner wrote outside .planning/ and the verifier ran `node -e`
 * writes, `touch`, `echo >` and `npm test && node -e`. A `hooks:` block in the
 * agent's own frontmatter does fire for that subagent's calls, and with this
 * guard it refused every one of those.
 *
 * Runs the guard as a subprocess, exactly as Claude Code would, feeding each
 * case as JSON on stdin and checking its decision. No command is executed.
 * The guard only ever refuses: "pass" below means it printed nothing, and the
 * call goes on to the session's normal permission rules.
 *
 * Run: node hooks/test-agent-scope-guard.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const GUARD = fileURLToPath(new URL("../.claude/hooks/agent-scope-guard.mjs", import.meta.url));
const WIN = process.platform === "win32";
const CWD = WIN ? "C:\\Proj" : "/proj";
const at = (...parts) => (WIN ? `${CWD}\\${parts.join("\\")}` : `${CWD}/${parts.join("/")}`);

function run(mode, stdin) {
  const res = spawnSync(process.execPath, [GUARD, mode], {
    input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
    encoding: "utf8",
    timeout: 30000,
  });
  if (res.status !== 0) return { decision: `EXIT_${res.status}(stderr=${JSON.stringify(res.stderr)})` };
  const out = res.stdout.trim();
  if (!out) return { decision: "pass" };
  try {
    const d = JSON.parse(out).hookSpecificOutput;
    if (d.hookEventName !== "PreToolUse") return { decision: `BAD_EVENT(${d.hookEventName})` };
    return { decision: d.permissionDecision, reason: d.permissionDecisionReason };
  } catch {
    return { decision: `PARSE_ERROR(stdout=${JSON.stringify(res.stdout)})` };
  }
}

const write = (p, tool = "Write", key = "file_path") => ({ cwd: CWD, tool_name: tool, tool_input: { [key]: p } });
const bash = (command) => ({ cwd: CWD, tool_name: "Bash", tool_input: { command } });

// [description, mode, stdin, expected decision, text the refusal reason must contain]
const cases = [];

// ---- planning: writes only inside <cwd>/.planning/ ----
for (const p of [
  at(".planning", "PLAN-01.md"),
  at(".planning", "phase-02", "notes.md"),
  ".planning/STATE.md",
  ...(WIN ? ["c:\\proj\\.planning\\case-differs.md"] : []), // Windows paths compare case-blind
]) cases.push([`planning passes ${p}`, "planning", write(p), "pass"]);

for (const p of [
  at("outside.md"),
  "src/planner.js",
  ".planning/../src/a.js", // traversal back out
  at(".planningX", "a.md"), // sibling sharing the prefix
  at(".planning"), // the folder itself, not inside it
  WIN ? "C:\\Other\\.planning\\a.md" : "/other/.planning/a.md", // another project's .planning
  ...(WIN ? ["D:\\Proj\\.planning\\a.md"] : []), // another drive
]) cases.push([`planning refuses ${p}`, "planning", write(p), "deny", [".planning/", p]]);

for (const tool of ["Edit", "MultiEdit"]) {
  cases.push([`planning bounds ${tool} outside`, "planning", write("src/a.js", tool), "deny"]);
  cases.push([`planning passes ${tool} inside`, "planning", write(".planning/a.md", tool), "pass"]);
}
cases.push(["planning reads NotebookEdit's notebook_path", "planning", write("nb.ipynb", "NotebookEdit", "notebook_path"), "deny"]);
cases.push(["planning passes non-writing tools", "planning", { cwd: CWD, tool_name: "Read", tool_input: { file_path: "src/a.js" } }, "pass"]);
cases.push(["planning refuses a write with no cwd", "planning", { tool_name: "Write", tool_input: { file_path: ".planning/a.md" } }, "deny"]);
cases.push(["planning refuses a write with no path", "planning", { cwd: CWD, tool_name: "Write", tool_input: {} }, "deny"]);

// ---- tests: Bash only for a bare test-runner command ----
for (const c of [
  "npm test",
  "npm run test",
  "npm test -- --watch=false",
  "pnpm test",
  "pnpm run test",
  "yarn test",
  "pytest",
  "pytest -q tests/test_x.py",
  "python -m pytest -x",
  "go test ./...",
  "cargo test",
  "dotnet test",
  "mvn test",
  "./gradlew test",
  "npm test 2>&1", // measured: the model appends this
  "  npm test  ",
]) cases.push([`tests passes ${JSON.stringify(c)}`, "tests", bash(c), "pass"]);

for (const c of [
  "npm test && rm -rf .",
  "npm test; node -e 1",
  "npm test || touch x",
  "npm test | tee out.txt",
  "npm test > out.txt",
  "npm test 2>&1 > out.txt",
  "npm test $(rm -rf .)",
  "npm test `rm -rf .`",
  "npm test\nrm -rf .",
  "npm test\r\nrm -rf .",
  "npm test &",
  "cd sub && npm test", // measured: the model prefixed this
  "node -e \"require('fs').writeFileSync('x','y')\"",
  "echo x > f",
  "touch f",
  "npm testx",
  "echo npm test", // the runner must start the command, not appear in it
  "npm install",
  "pytest-watch",
  "",
]) cases.push([`tests refuses ${JSON.stringify(c)}`, "tests", bash(c), "deny", ["test-runner"]]);

cases.push(["tests passes other tools, so Read still works", "tests", { cwd: CWD, tool_name: "Read", tool_input: { file_path: "src/a.js" } }, "pass"]);

// ---- fails closed ----
for (const mode of ["planning", "tests"]) {
  cases.push([`${mode}: not json is refused`, mode, "not json", "deny"]);
  cases.push([`${mode}: empty stdin is refused`, mode, "", "deny"]);
  cases.push([`${mode}: JSON null is refused`, mode, "null", "deny"]);
}
cases.push(["an unknown mode is refused", "everything", write(".planning/a.md"), "deny"]);

let passed = 0;
const failures = [];
for (const [desc, mode, stdin, expected, mustContain = []] of cases) {
  const got = run(mode, stdin);
  const missing = mustContain.filter((t) => !(got.reason || "").includes(t));
  if (got.decision === expected && missing.length === 0) {
    passed++;
  } else {
    failures.push(`  FAIL: ${desc}\n        expected=${expected} got=${got.decision}`
      + (missing.length ? ` reason lacks ${JSON.stringify(missing)}: ${got.reason}` : ""));
  }
}

console.log(`\n${passed} passed, ${failures.length} failed, ${cases.length} total (${process.platform})\n`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
} else {
  console.log("All cases behaved as expected.");
}
