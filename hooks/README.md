# GSD-Light hooks

## gsd-destructive-guard.mjs

A Claude Code **PreToolUse** hook that gates destructive shell commands with an
`ask` confirmation, regardless of how the command is spelled or chained.

### Why this exists

GSD-Light originally gated destructive commands with declarative `ask` rules in
`settings.json` (e.g. `Bash(rm:*)`). Phase 4 portability testing on Windows found
these brittle: when Claude Code runs a deletion via a PowerShell cmdlet
(`Remove-Item`) rather than `rm`, a rule written as `Bash(rm:*)` does not match,
and the command falls through to the generic permission prompt (or, in some
configurations, runs ungated). Adding per-spelling rules
(`Bash(Remove-Item:*)`, `Bash(del:*)`, ...) was tested and still proved
unreliable: pattern-matching command *spellings* cannot robustly cover every way
a deletion can be expressed.

A PreToolUse hook inspects the actual command string before execution and decides
`allow` / `ask` / `deny` with arbitrary logic. It catches the destructive
*operation* regardless of spelling, and per the Claude Code permission model
(`deny` > `ask` > `allow`, hooks evaluated alongside rules) it works even under
`bypassPermissions` / `--dangerously-skip-permissions`, which skip interactive
confirmations but not hooks.

### Design principles

- **Fail closed.** Any error, unparseable input, or uncertainty returns `ask`,
  never `allow`. A malfunction can never silently wave a destructive command
  through. (Verified by the malformed-input cases in the test suite.)
- **`ask`, never `deny`.** The hook prompts for confirmation; it never hard-blocks.
  The user can always proceed deliberately, so the hook cannot wedge the workflow.
- **Spelling-agnostic.** Gates file/dir deletion across `rm`, `rmdir`, `unlink`,
  `Remove-Item`, the `ri` alias, `rd`, `del`, `erase`, and the
  `[System.IO.File|Directory]::Delete` .NET form, plus destructive git
  (`reset --hard`, `branch -d/-D`, `push --force`/`-f`/`--force-with-lease`,
  `clean -f`).
- **Conservative on false positives.** Matches destructive operations as tokens
  (with separators / word boundaries), so it does not fire on innocent commands
  that merely contain a substring (e.g. `npm`, a filename like `alarm.txt` or
  `deleteme.ts`, or `rm` appearing only inside a commit message string).
- **Bash-only.** Non-Bash tools (Read, Write, etc.) pass through untouched.

### Registration

Save the script to your hooks directory (mirroring however your machine already
invokes Node for hooks). On the reference Windows setup:

`C:\Users\<you>\.claude\hooks\gsd-destructive-guard.mjs`

Then register it as a `PreToolUse` hook with a `Bash` matcher in
`~/.claude/settings.json` (user scope, so it protects all projects). It sits as a
sibling of any other hook events (e.g. `SessionStart`):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "\"C:/Program Files/nodejs/node.exe\" \"C:/Users/<you>/.claude/hooks/gsd-destructive-guard.mjs\""
          }
        ]
      }
    ]
  }
}
```

Use the same Node-invocation form your machine already uses for other working
hooks (explicit `node.exe` path, forward slashes, escaped quotes on Windows).
Restart Claude Code after editing settings; hooks load at session start.

### Relationship to the `ask` rules

The hook supersedes the per-spelling destructive `ask` rules. The rules may be
left in place as harmless redundancy (they agree with the hook: both resolve to
`ask`), or removed once the hook is confirmed working. Credential protection is a
separate concern and stays as `deny` rules (`Read(**/.env)`, `Read(**/.sfdx/**)`,
etc.) — those work reliably and are not replaced by this hook.

### Testing

`test-guard.mjs` is a regression suite that runs the hook as a subprocess and
asserts the `permissionDecision` for 41 cases: deletions in every spelling,
destructive git, innocent commands that contain destructive substrings (must
`allow`), non-Bash tools (must `allow`), and malformed input (must `ask`,
fail-closed). No real commands are executed — only the hook's *decision* is
checked, by feeding JSON on stdin.

```
node test-guard.mjs
```

Expected: `41 passed, 0 failed`.

### Verifying a live install (defeating silent failure)

After registering the hook, do **not** treat "a prompt appeared" as proof it
fired — the generic permission prompt or an existing `ask` rule can produce a
similar prompt without the hook running. Instead, test a deletion spelling that
**no** `ask` rule covers (e.g. `erase` or `unlink`). If the confirmation prompt
cites the hook by name and reason —
`Hook PreToolUse:Bash ... Destructive operation detected: erase (deletion)` —
the hook is genuinely firing. Also confirm a safe command (e.g. `npm --version`)
runs without a destructive-operation prompt, to check there are no false
positives in the live wiring.

## agent-scope-guard.mjs

A **PreToolUse** hook that bounds two subagents: gsd-planner may write only
inside `.planning/`, and gsd-verifier may run only a bare test-runner command.
Unlike the destructive guard, it is not registered in `settings.json` and it
does not live in this folder. It lives in `.claude/hooks/`, beside the agents,
and each agent wires it from its own frontmatter:

```yaml
hooks:
  PreToolUse:
    - matcher: "Write|Edit|MultiEdit|NotebookEdit"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/agent-scope-guard.mjs" planning || exit 2'
```

So copying `.claude/agents` and `.claude/hooks` into a project is the whole
install. It needs `node` on the PATH.

### Why this exists

The agents used to state their scopes as patterns in `tools:`, as
`Write(.planning/**)` and `Bash(npm test:*)`. Measured 2026-12-18 on Claude Code
2.1.172, headless, a pattern there is reduced to the bare tool name. It neither
scoped the tool nor pre-approved the calls it named: under acceptEdits, auto,
and default with a session-wide allow, the planner wrote outside `.planning/`
and the verifier wrote files through `node -e`, `echo >` and `touch`. A hook in
the agent's own frontmatter fires for that subagent's calls, and this one
refused every such call in all of those modes.

### Design principles

- **It only refuses.** A call it lets through still meets the session's normal
  permission rules and any other hooks, so it narrows an agent and never
  widens one.
- **Fail closed.** Unreadable input and an unknown mode are refused. The
  `|| exit 2` in the hook command turns a missing script, a crashing script or
  a missing `node` into a block. Measured with the script removed: every write
  and every command of both agents was blocked with `PreToolUse ... hook error
  ... Cannot find module`.
- **Tests mode is strict.** It allows only `npm test`, `npm run test`,
  `pnpm test`, `pnpm run test`, `yarn test`, `pytest`, `python -m pytest`,
  `go test`, `cargo test`, `dotnet test`, `mvn test` or `./gradlew test`, with
  arguments, run from the project root and optionally ending in `2>&1`. No
  `cd`, chaining, pipes, redirects or substitution. To use another runner, edit
  `RUNNER` in the script and add a case to the tests.
- **It bounds the command, not the test script.** `npm test` runs whatever
  `package.json` says, so a test script that writes files can still write them.

### Interaction with gsd-destructive-guard.mjs

The destructive guard answers `allow` to every Bash command it does not judge
destructive, including `npm test`. Measured 2026-12-18 with both loaded, in
default mode: the verifier's test command ran without asking, and this hook
still refused its `node -e`, `echo >`, `touch` and chained commands. Another
hook's `allow` does not override this one's `deny`.

### Testing

`test-agent-scope-guard.mjs` runs the guard as a subprocess and checks its
decision for 63 cases on Windows (a few path cases apply only there): writes
inside and outside `.planning/`, test runners and everything that is not one,
and malformed input. No command is executed.

```
node hooks/test-agent-scope-guard.mjs
```

Expected on Windows: `63 passed, 0 failed`. Removing each check from the guard
reds the suite: the shell-operator check 10 cases, the `..` traversal check 8,
the trailing-`2>&1` allowance 1, the runner's start anchor 1. The suite has
only been run on Windows; its POSIX path cases are unmeasured.
