# GSD-Light Architecture

## Purpose

GSD-Light is a lightweight, spec-driven development workflow for Claude Code
(Opus 4.7), built entirely on native Claude Code primitives: skills, subagents,
declarative permission rules, and hooks. Permission rules are the primary
guardrail; hooks are secondary, reserved for logic that cannot be expressed as
a rule. It has no custom CLI, SDK, installer, or runtime. It runs under Claude
Code's normal permission model and is never run with
`--dangerously-skip-permissions`.

It solves "context rot" (quality degradation as a context window fills) by
keeping the orchestrating session small and delegating heavy work to
fresh-context subagents, and it preserves continuity across sessions by writing
structured state to a `.planning/` directory in the target project.

## Design principles

1. One responsibility per command. Each skill does exactly one thing.

2. Least privilege. Every skill and subagent requests the minimum tools it
   needs. Never `Bash(*)`.

3. State lives on disk, not in the context window. Any session can rebuild
   orientation by reading `.planning/`.

4. Portability. No absolute paths, no home-directory assumptions, no
   machine-specific configuration. The system works unchanged when copied to
   another machine.

5. Explicit over inferred. Because Opus 4.7 follows instructions literally and
   delegates to subagents less aggressively by default, delegation intent and
   instruction scope are always stated explicitly.

## State files

All state lives in a `.planning/` directory at the root of the target project.
`.planning/` is git-ignored in tooling repos and is treated as working state,
not source.

Structured status data uses JSON. Narrative content uses Markdown.

### PROJECT.md (narrative, written once, updated rarely)

The vision and fixed context for the project.

- Project name and one-paragraph purpose

- Target users / stakeholders

- Hard constraints (tech stack, compliance, non-negotiables)

- Explicitly out of scope

Read by: gsd-discuss-phase, gsd-plan-phase. Written by: gsd-new-project.

### REQUIREMENTS.md (narrative + checklist)

What "done" means for the whole project.

- Numbered functional requirements

- Numbered non-functional requirements (security, performance, accessibility)

- Acceptance criteria per requirement, phrased so they can be verified

Read by: gsd-discuss-phase, gsd-plan-phase, gsd-verify-work. Written by:
gsd-new-project, amended only with user confirmation.

### ROADMAP.md (narrative, ordered)

The sequence of phases from start to milestone.

- Ordered list of phases, each with: a short title, a one-to-two sentence
  goal, and the requirement numbers it satisfies

ROADMAP.md does not record which phase is current; that position lives solely
in `STATE.current_phase`.

Read by: most commands. Written by: gsd-new-project.

### STATE.md (structured, the single source of truth for "where are we")

Current position and the decision log.

- `current_phase` (integer) — the single authoritative record of which phase is
  active. No other file stores this.

- `phase_status` (one of: not_started, discussed, planned, executing,
  verifying, needs_rework, shipped)

- `decision_log`: append-only list of {date, decision, rationale}

- `last_updated`

This file is JSON inside a fenced code block within the Markdown, so it is
both human-readable and machine-parseable.

Read by: every command at start except gsd-new-project, which creates it.
Written by: every command, at end.

### CONTEXT.md (narrative, per-phase, overwritten each phase)

The implementation decisions for the current phase only.

- Decisions captured during gsd-discuss-phase (API shapes, data structures,
  layouts, error handling, edge cases)

- "Reasonable defaults" applied where the user did not specify

Read by: gsd-plan-phase, gsd-execute-phase. Written by: gsd-discuss-phase.

### PLAN-NN.md and VERIFICATION-NN.md (narrative, per-phase, retained)

The executable plan and the verification report for a phase, where `NN` is the
zero-padded phase number (for example `PLAN-01.md`, `VERIFICATION-01.md`).

- `PLAN-NN.md`: the small, ordered, executable plan for phase `NN`, each step
  traceable to the requirement numbers it satisfies.

- `VERIFICATION-NN.md`: the structured pass/fail outcome for phase `NN`, with
  per-requirement status and a diagnosis for each failure.

These files are phase-numbered and retained — one pair per phase — so they form
an audit trail of how each phase was planned and judged. Unlike `CONTEXT.md`,
which is working scratch overwritten each phase, the plan and verification are
deliberately not overwritten.

`PLAN-NN.md` read by: gsd-execute-phase, gsd-verify-work. Written by: gsd-planner
(delegated from gsd-plan-phase). `VERIFICATION-NN.md` read by: gsd-ship, and
gsd-execute-phase on a rework loop. Written by: gsd-verify-work.

## The command loop

Six commands, run in order, looping discuss -> plan -> execute -> verify ->
ship per phase until a milestone is complete.

| Command            | Single responsibility                              | Reads                                  | Writes                          | Delegates to        |
|--------------------|----------------------------------------------------|----------------------------------------|---------------------------------|---------------------|
| gsd-new-project    | Turn an idea into PROJECT, REQUIREMENTS, ROADMAP   | user input                             | PROJECT, REQUIREMENTS, ROADMAP, STATE | gsd-researcher (optional) |
| gsd-discuss-phase  | Capture implementation decisions for one phase     | PROJECT, REQUIREMENTS, ROADMAP, STATE  | CONTEXT, STATE                  | none                |
| gsd-plan-phase     | Produce a small, executable plan for one phase     | PROJECT, REQUIREMENTS, ROADMAP, CONTEXT, STATE | PLAN-NN.md, STATE | gsd-researcher, gsd-planner |
| gsd-execute-phase  | Build the phase against its plan                   | PLAN-NN.md, CONTEXT, STATE, VERIFICATION-NN.md (on rework) | source code, STATE | none                |
| gsd-verify-work    | Check built work against the phase's requirements  | REQUIREMENTS, PLAN-NN.md, the built source code under test, STATE | VERIFICATION-NN.md, STATE | gsd-verifier        |
| gsd-ship           | Finalize the phase and advance the position to the next phase | STATE, ROADMAP, VERIFICATION-NN.md | STATE                  | none                |

Execution is serial in this version: `gsd-execute-phase` builds the phase
itself and delegates to no subagent. Parallel execution across independent plan
steps is a deliberate future enhancement and is not part of the current
contract.

### Phase status ownership

Each `phase_status` value is owned by exactly one command, which sets it at the
end of its run.

| phase_status  | Owning command    | When it is set                                                        |
|---------------|-------------------|-----------------------------------------------------------------------|
| not_started   | gsd-new-project   | Initial state for the first phase, at project creation                |
| discussed     | gsd-discuss-phase | After the phase's implementation decisions are captured               |
| planned       | gsd-plan-phase    | After the phase plan is written                                       |
| executing     | gsd-execute-phase | When building begins, and again on return from `needs_rework`         |
| verifying     | gsd-verify-work   | When verification runs; left in place on a pass (the report records it) |
| needs_rework  | gsd-verify-work   | On a failed verification; the loop returns to gsd-execute-phase       |
| shipped       | gsd-ship          | When the phase is finalized and the position advances                 |

Note: this mapping sets `not_started` only for the first phase. When `gsd-ship`
advances `current_phase` to the next phase, no command re-initialises that
phase to `not_started`; the next recorded status is `discussed`, set when
`gsd-discuss-phase` runs for it. If an explicit `not_started` per phase is
wanted, that transition would need an owner (a candidate for the gsd-ship pass).

### Verification gate and rework

`gsd-verify-work` writes its pass/fail result to the verification report and
records the outcome in `STATE`. On a failure it sets `phase_status` to
`needs_rework`; the loop then returns to `gsd-execute-phase`, which reads
`VERIFICATION-NN.md`, sets `phase_status` back to `executing`, and addresses the
diagnosed failures before `gsd-verify-work` runs again. `gsd-ship` reads the verification report and
refuses to ship a phase whose most recent verification did not pass.

### Confirmation gates

`gsd-execute-phase` and `gsd-ship` must pause and confirm with the user before
any irreversible action (git push, PR creation, file or branch deletion). These
gates are enforced by native permission rules in `settings.json`: destructive
operations are matched by `ask` or `deny` rules (for example `ask` on
`Bash(git push *)`, `Bash(gh pr create *)`, and the file- and branch-deletion
commands), which take precedence over any `allow` rule. They are declarative
settings, not instructions the model can talk itself out of. For deletion and
destructive-git commands, the robust spelling-independent gate is the PreToolUse
hook in `hooks/` (see Permissions and guardrails, and `hooks/README.md`); the
per-spelling `ask` rules are superseded by it but retained as harmless
redundancy. OS-level sandboxing of the Bash tool is available as an optional
additional hardening layer.

## Subagents

Three subagents in `.claude/agents/`, each running in isolated context.

- gsd-researcher: read-only. Gathers context on a phase and returns a findings
  summary. Tools: Read, Grep, Glob. No Write, no Bash.

- gsd-planner: reads research and roadmap, writes a phase plan into
  `.planning/`. Tools: Read, Write. No Edit, no Bash. A PreToolUse hook in its
  own frontmatter refuses any write outside `.planning/`.

- gsd-verifier: checks built work against requirements, returns structured
  pass/fail with diagnosed failures. Tools: Read, Bash. No Write or Edit. A
  PreToolUse hook in its own frontmatter refuses every Bash command except a
  bare test-runner command. (This separation is deliberate: the thing that
  judges the work cannot alter the work directly. The hook bounds the command,
  not what the project's test script does when it runs.)

An agent's `tools:` line is enforced as a list of tool names: a tool it names
is granted and a tool it leaves out is absent. A pattern in it, such as
`Write(.planning/**)` or `Bash(npm test:*)`, is reduced to the bare tool name.
It neither scopes the tool nor pre-approves the calls it names (measured
2026-12-18 on Claude Code 2.1.172, under default, acceptEdits and auto). So the
planner's and verifier's scopes live in their hooks. Both run
`.claude/hooks/agent-scope-guard.mjs` (tests in
`hooks/test-agent-scope-guard.mjs`) and need `node` on the PATH. The hook
refuses if the script or `node` is missing, so a missing piece stops the agent
rather than leaving it unbounded. It only refuses: a call it lets through still
meets the session's permission rules.

These tool grants must stay consistent with the Permissions and guardrails
section; an editor changing one must update the other.

## Permissions and guardrails

Guardrails are declarative permission rules in `settings.json` wherever
possible, because rules are deterministic and cannot be reasoned away by the
model. Precedence is `deny` over `ask` over `allow`.

- Least privilege is declared, and for skills it is not enforced. Each skill
  lists the tools it is meant to use in its `allowed-tools` line. Measured
  2026-12-18 on Claude Code 2.1.172 and 2.1.352, that line only pre-approves (a
  matching call runs without a prompt) and never restricts (a call outside it
  runs wherever the session's permission mode allows it, and is refused only
  where the session would refuse it anyway). `Write(path)` entries pre-approve
  nothing, because Claude Code checks file writes against `Edit(path)` rules.
  On 2.1.172 a skill that Claude invokes itself, rather than the user typing
  its slash command, gets no pre-approval at all. So a skill's tool limits are
  instructions to the model; the `deny` and `ask` rules below are what bind it.
  Subagents differ: an agent's `tools:` line does restrict, to the tools it
  names, but a pattern in it scopes nothing (see Subagents). So `gsd-planner`
  has Write, held to `.planning/` by the hook in its frontmatter, and
  `gsd-verifier` has no Write or Edit at all. It returns its result for the
  command to persist, and the hook in its frontmatter holds its Bash to
  test-runner commands, so the thing that judges the work cannot alter it
  directly.

- Subagent dispatch is declared per skill, not enforced. Subagents are invoked
  via the `Agent` tool (renamed from `Task` in Claude Code v2.1.63). Each
  delegating skill names the subagents it is meant to spawn with
  `Agent(agent_type)` in its `allowed-tools`, never a bare `Agent`:
  gsd-new-project `Agent(gsd-researcher)`; gsd-plan-phase
  `Agent(gsd-researcher), Agent(gsd-planner)`; gsd-verify-work
  `Agent(gsd-verifier)`. gsd-discuss-phase names none. These entries change
  nothing: an Agent call needs no approval, so a skill can spawn any subagent in
  any permission mode (measured 2026-12-18 on 2.1.172 and 2.1.352). Which
  subagent a skill delegates to is an instruction in its body.

- Credential protection via `deny` rules. Reads of sensitive credential paths
  are denied (for example `Read(**/.env)`, and the equivalents for `.sfdx`,
  `.sf`, `.ssh`, and `.aws`), preventing a poisoned project file from causing
  secret inlining into a prompt. Because `deny` outranks `allow`, no broader
  grant can re-enable these reads.

- Destructive-command gating via `ask` rules. Irreversible operations require
  confirmation (for example `ask` on `Bash(git push *)`, `Bash(gh pr create *)`,
  and file- and branch-deletion commands), as described under Confirmation
  gates. For destructive *deletion and git* commands specifically, the robust
  mechanism is the PreToolUse hook at `hooks/gsd-destructive-guard.mjs`, which
  gates the operation regardless of spelling (`rm`/`Remove-Item`/`del`/`erase`/…)
  and supersedes the brittle per-spelling `ask` rules; those rules are retained
  only as harmless redundancy. Registration and live-verification live in
  `hooks/README.md`.

- Hooks are reserved for logic that cannot be expressed as a declarative rule.
  They block rather than warn, and are used only where a static allow/deny/ask
  pattern is insufficient. The subagent scopes are one such case: a pattern in
  an agent's `tools:` line does not express them (see Subagents), so
  gsd-planner and gsd-verifier each carry a PreToolUse hook in their own
  frontmatter, running `.claude/hooks/agent-scope-guard.mjs`. Unlike the
  destructive-command hook, these need no registration in `settings.json`.

OS-level sandboxing of the Bash tool is available as an optional additional
hardening layer on top of these rules.

### Verified capability facts and their limits

A Claude Code capability check confirmed the following, which bound what this
security model can and cannot promise.

- **CRITICAL — the guarantees depend on the parent session's permission mode.**
  Treat every guarantee here as void under `bypassPermissions`
  (`--dangerously-skip-permissions`). It was not measured, and GSD-Light's
  security guarantees depend, as a hard prerequisite, on never running the
  parent session in that mode (consistent with the Purpose section's
  commitment never to use `--dangerously-skip-permissions`). `acceptEdits` and
  `auto` do not void the subagent restrictions. Measured 2026-12-18 on Claude
  Code 2.1.172, headless, with the agents' frontmatter as shipped: under
  default, acceptEdits, auto, and default with Write and Bash allowed
  session-wide, a tool left out of an agent's `tools:` line stayed absent. The
  planner's and verifier's hooks refused every write outside `.planning/` and
  every command but a bare test runner. Without the hooks, when the scopes were
  `tools:` patterns, the verifier's Bash wrote files with `echo >` and `touch`
  under acceptEdits. What the mode changes is which allowed calls run without
  asking. The planner's write inside `.planning/` asked under default and ran
  under the others. A test command asked under default and acceptEdits and ran
  under auto. With the optional `hooks/gsd-destructive-guard.mjs` installed, a
  test command ran without asking under default too, and the agent hook still
  refused the rest. The interactive app, which prompts where a headless run
  refuses, was not measured.

- **CRITICAL — the guarantees depend on genuine subagent context isolation.**
  GSD-Light's subagents (especially gsd-verifier) are trusted precisely because
  each runs in fresh, isolated context and judges only from the current files
  and test results. Any tool or plugin that injects cross-session memory or
  shared context into a session silently defeats that isolation. The observed
  case is the `claude-mem` plugin (`thedotmack/claude-mem`), which carries
  memory of prior sessions into the current one. Concrete consequence: with such
  memory injection active, gsd-verifier can report a **false PASS on broken
  code** — it confabulates a pass from stale remembered state (the
  previously-correct code) instead of reporting the actually-failing test suite.
  This was observed directly during the 2026-05-24 calibration spike: with
  `claude-mem` enabled the verifier falsely PASSed deliberately-broken code;
  with it disabled, the same blind verification on the same code correctly
  FAILED, named the failing test, and diagnosed the regression to the line
  (`int` vs `bool`), setting `needs_rework`. **Rule: GSD-Light must be run with
  memory/context-injection plugins disabled.** Operating decision: `claude-mem`
  is kept disabled. Like the `bypassPermissions` caveat above, this condition
  voids the guarantees silently — nothing in the workflow surfaces it — so it is
  a candidate for active enforcement (a SessionStart check that refuses to run,
  or warns, when a memory-injection plugin is detected) when the
  hooks/permissions layer is built, rather than relying on the operator to
  remember.

- **Not all context/memory plugins behave the same — test each one before
  trusting it.** The `claude-mem` finding above does *not* generalise to every
  context plugin. The `context-mode` plugin (its `ctx-*` skills plus a
  `context-mode` SessionStart cache-heal hook) was tested on 2026-05-25 with the
  same deliberate-break verifier test used to expose `claude-mem`: with
  `context-mode` active, a correct build verified **PASS**, and a deliberately
  broken build (inverted logic) was correctly caught as **FAIL** with accurate
  test counts and line-level diagnosis. So `context-mode` does **not** contaminate
  the verifier — it judges from the current files and test results, not from
  injected state — and is safe to run alongside GSD-Light. The contrast with
  `claude-mem` (which injects cross-session memory and produces a false PASS) is
  the point: **a context/memory-injection plugin must be tested individually with
  the deliberate-break verifier test — correct build PASSes, deliberately broken
  build FAILs with accurate diagnosis — before it is trusted alongside GSD-Light.**
  Membership in the "context plugin" category is not sufficient to clear or to
  condemn a plugin; only the test result is.

- **An agent's `tools:` line restricts by tool name, and only by tool name.** A
  subagent declared with a `tools` allowlist may use only the tools on that
  list; omitting one makes it absent. Measured 2026-12-18 on Claude Code
  2.1.172: an agent without Write or Bash had neither under default,
  acceptEdits or auto, nor in a session that allowed both. But a pattern in the
  list is reduced to its tool name, so it scopes nothing. And omitting `Write`
  does not by itself stop an agent writing if it has Bash. Measured the same
  day, with the verifier's old `Bash(npm test:*)`-style patterns, its Bash ran
  `node -e` writes, `echo >` and `touch` wherever the session allowed them. That
  is why gsd-verifier's Bash is bounded by a hook in its frontmatter, not by its
  tools line.

- **Per-agent path containment needs a hook.** Subagents inherit the parent's
  working directory. A path pattern in `tools:` cannot narrow that (see above),
  but a PreToolUse hook in the agent's own frontmatter can: it fires for that
  subagent's own calls (measured 2026-12-18), and gsd-planner's refuses any
  write outside `.planning/`. Containing the main session's own writes to the
  project tree is a separate concern. That remains a `settings.json` deny-rule
  matter, deferred to a later hardening pass (see `docs/PROPOSED-SETTINGS.md`).

Future hardening option (not a current change): subagents also support a
`disallowed-tools` denylist. gsd-verifier could be given an explicit
`Write, Edit, MultiEdit` denial as defense-in-depth alongside its allowlist.
This is recorded as an option for a later phase, not adopted here.

## Non-goals

GSD-Light deliberately does not include: a multi-runtime installer, an npm
package, a WebSocket viewer, a standalone CLI, crypto/token anything, telemetry,
or auto-update. Adding any of these reintroduces the maintenance and security
burden this design exists to avoid.
