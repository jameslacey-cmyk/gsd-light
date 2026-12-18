---
name: gsd-ship
description: >-
  Finalize the current phase and advance the position to the next phase. Run
  after gsd-verify-work has produced a passing verification. It gates hard on the
  verification report — it REFUSES to ship a phase whose latest verification did
  not pass — and it advances current_phase in STATE only (it does not write a
  pointer to ROADMAP). Finalization may push or open a PR, which are irreversible
  and require confirmation. It does not delegate.
allowed-tools: Read(.planning/**), Write(.planning/STATE.md), Bash(git add:*), Bash(git commit:*), Bash(git tag:*), Bash(git push:*), Bash(gh pr create:*)
---

# gsd-ship

Single responsibility: finalize the current phase and advance the position.
Nothing else.

## Reads / writes (per the architecture command table)

- Reads: `.planning/VERIFICATION-NN.md` (the verification report),
  `.planning/STATE.md`, and `.planning/ROADMAP.md`.
- Writes: `.planning/STATE.md` only. It advances `current_phase`. It does **not**
  write a current-phase pointer to `ROADMAP.md` — position lives solely in
  `STATE.current_phase`.

## The verification gate — refuse to ship a failed phase

Read `VERIFICATION-NN.md` for the current phase. **If the latest verification
did not pass, refuse to ship**: do not advance `current_phase`, do not change
`phase_status`, and tell the user the phase must go back through
gsd-execute-phase / gsd-verify-work. Only proceed when the report records a pass.

## Phase status (per the transition table, closing the Phase 2a gap)

On a passing verification and user confirmation:

1. Record phase `NN` as `shipped` in `decision_log` (date, decision, rationale).
2. If `ROADMAP.md` has a next phase, advance `current_phase` to it and set
   `phase_status` to `not_started`, so every phase begins from the same clean
   state as the first. (This closes the Phase 2a gap where no command
   re-initialised a newly advanced phase.)
3. If there is no next phase, the milestone is complete: leave `phase_status` at
   `shipped` and do not advance `current_phase`.
4. Refresh `last_updated`.

## Procedure

1. Read `STATE.md` (`current_phase`), `ROADMAP.md`, and `VERIFICATION-NN.md`.
2. Apply the verification gate above; stop if it did not pass.
3. Confirmation gate (see below) for any irreversible finalization step.
4. Update `STATE.md` per Phase status, then perform the confirmed finalization
   (commit the STATE advance; optionally tag, push, open PR).

## Delegation

None. gsd-ship does not delegate.

## Confirmation gate (enforced for push and PR by settings `ask` rules)

`git push`, PR creation, and any other irreversible finalization must stop and
confirm with the user before running. For push and PR creation this is
enforced once the `ask` rules in `docs/PROPOSED-SETTINGS.md` (in the gsd-light
repo) are in `~/.claude/settings.json`: they cover `git push` (and its force
variants) and `gh pr create`. `deny` outranks `ask` outranks `allow`, so this
skill's own `Bash(git push:*)` and `Bash(gh pr create:*)` do not lift them.
Measured 2026-12-18 for `git push`: refused in default, acceptEdits and auto
mode, and with `--allowedTools Bash`, while a skill carrying this exact line was
active, and the remote received nothing. `gh pr create` was not measured; its
rule has the same shape. Any other irreversible step no rule covers rests on
this instruction alone.

## Tool grants (what the allowed-tools line does)

Measured 2026-12-18 on Claude Code 2.1.172 and 2.1.352. The line only
pre-approves: a matching call runs without a prompt. It never restricts: a call
outside it runs wherever the session's permission mode allows it, and is refused
only where the session would refuse it anyway. On 2.1.172 a skill gets even the
pre-approval only when the user types its slash command; when Claude invokes it,
nothing is pre-approved. On 2.1.352 (the desktop app) both work.

- `Read(.planning/**)`: reads STATE, ROADMAP, and the verification report.
  Reads inside the project need no approval anyway, and it does not stop a
  source read: that ship reads no source is an instruction.
- `Write(.planning/STATE.md)`: does nothing. Claude Code checks writes against
  `Edit(...)` rules and never matches a `Write(path)` rule. So the STATE advance
  still prompts in default mode, and nothing stops a write to ROADMAP or any
  other file. That STATE is the only file ship writes is an instruction.
- `Bash(git add:*)`, `Bash(git commit:*)`, `Bash(git tag:*)`: pre-approve
  committing and tagging the finalized STATE locally (measured for `git add`
  and `git commit`, which ran without a prompt in default and acceptEdits mode).
- `Bash(git push:*)`, `Bash(gh pr create:*)`: in practice pre-approve nothing,
  because the `ask` rules above outrank them; push and PR creation still prompt.
- The line does not limit Bash to these prefixes: any other command runs
  wherever the session allows it. `reset --hard`, `branch -D` and `rm` prompt
  because `ask` rules cover them, not because they are missing here.

## Constraints

- All paths relative and portable. No absolute or home-directory references.
