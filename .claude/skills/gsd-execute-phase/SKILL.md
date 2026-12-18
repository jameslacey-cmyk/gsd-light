---
name: gsd-execute-phase
description: >-
  Build the current phase against its plan (PLAN-NN.md), writing source code and
  updating STATE. Run after the phase has been planned, or when a phase has
  looped back from a failed verification (needs_rework) to address the diagnosed
  failures. This is the only skill meant to write source. Its allowed-tools line
  pre-approves source edits and build/test commands; it does not stop any other
  call. It does not delegate.
allowed-tools: Read, Write(src/**), Edit(src/**), Write(.planning/STATE.md), Bash(npm install:*), Bash(npm ci:*), Bash(npm run build:*), Bash(npm test:*), Bash(npm run test:*), Bash(pnpm install:*), Bash(pnpm build:*), Bash(pnpm test:*), Bash(yarn install:*), Bash(yarn build:*), Bash(yarn test:*), Bash(pytest:*), Bash(python -m pytest:*), Bash(go build:*), Bash(go test:*), Bash(go run:*), Bash(cargo build:*), Bash(cargo test:*), Bash(cargo run:*), Bash(dotnet build:*), Bash(dotnet test:*), Bash(make:*)
---

# gsd-execute-phase

Single responsibility: build the current phase against its plan. Nothing else.

## Reads / writes (per the architecture command table)

- Reads: the phase plan (`.planning/PLAN-NN.md`), `.planning/CONTEXT.md`,
  `.planning/STATE.md`, and the project's existing source.
- On a rework loop only: also reads `.planning/VERIFICATION-NN.md` to learn the
  diagnosed failures it must address. (Note: the command table lists this read
  for verify/ship but not execute; it is required here for rework. See the
  discrepancy note at the end.)
- Writes: source code (project source roots, see Tool grants) and
  `.planning/STATE.md`.

## Phase status (per the transition table)

- At the start of a run, set `phase_status` to `executing` and refresh
  `last_updated`.
- This applies both to a first build and to a return from `needs_rework`: in
  both cases the phase is `executing` while this skill works.
- Leave `phase_status` as `executing` when done; gsd-verify-work moves it to
  `verifying` next.

## Procedure

1. Read `STATE.md` for `current_phase`; set `phase_status` to `executing`.
2. Read `PLAN-NN.md` and `CONTEXT.md` for the current phase. If `phase_status`
   was `needs_rework`, also read `VERIFICATION-NN.md` and treat its diagnosed
   failures as the work list.
3. Build the phase: write new source and edit existing source within the
   project's source roots, compiling/running as needed (see Tool grants).
4. Update `STATE.md`: keep `phase_status` at `executing`, refresh
   `last_updated`, and append any notable build decision (date, rationale) to
   `decision_log`.

## Build scope

Build only the minimum that satisfies the plan and the requirements it traces
to. A detailed plan describes the outcome; it is not a licence to build beyond
it. Add no speculative features, no configuration options nobody asked for, no
single-use abstractions, and no error handling for conditions that cannot occur.

If a requirement seems to need structure well beyond what the plan describes, do
not expand on your own. Append the tension to `decision_log` (date, the
mismatch, why it matters) and defer it back to plan/discuss, rather than
over-building here.

## Delegation

None. Execution is serial in this version (see the architecture's command
loop); this skill builds the phase itself and does not delegate.

## Confirmation gate (partly enforced by settings `ask` rules)

Before any irreversible action — file or directory deletion, destructive git
(`reset --hard`, `branch -D`, force operations), or anything that loses work —
stop and confirm with the user. Part of this gate is enforced once the `ask`
rules in `docs/PROPOSED-SETTINGS.md` (in the gsd-light repo) are in
`~/.claude/settings.json`: they cover `rm`, `git push` and its force variants,
`git reset --hard` and `git branch -D`. `deny` outranks `ask` outranks `allow`,
so no allow rule lifts them, this skill's own line included. Measured
2026-12-18 for `git push`: it was refused in default, acceptEdits and auto mode,
and with `--allowedTools Bash`, while a skill granting `Bash(git push:*)` was
active. The optional hook in the gsd-light repo's `hooks/` folder, once
registered, also asks before other deletion spellings and `git clean -f`.
Anything neither covers, such as `git checkout -- <file>`, `git restore` or a
script that deletes files, rests on this instruction alone: leaving a command
out of `allowed-tools` does not block it.

## Tool grants (what the allowed-tools line does)

Measured 2026-12-18 on Claude Code 2.1.172 and 2.1.352. The line only
pre-approves: a matching call runs without a prompt. It never restricts: a call
outside it runs wherever the session's permission mode allows it, and is refused
only where the session would refuse it anyway. On 2.1.172 even the pre-approval
applies only when the user types `/gsd-execute-phase`; when Claude invokes the
skill itself, nothing is pre-approved. On 2.1.352 (the desktop app) both work.

- `Read`: pre-approves reads anywhere, needed to read existing source and the
  planning files. Credential paths stay denied by the `deny` rules in
  `docs/PROPOSED-SETTINGS.md` (`Read(**/.env)`, etc.), once they are in
  `~/.claude/settings.json`; `deny` outranks any allow.
- `Edit(src/**)`: pre-approves both Edit and Write under `src/`, because Claude
  Code checks every file-writing tool against `Edit` rules. **Source layout is
  project-specific**: `src/**` is the default, and a target project should
  change it to its real source roots (for example `lib/**`, `app/**`,
  `packages/**`, `tests/**`). Do not broaden it to a bare `Edit` or `Edit(**)`,
  or add `.planning/**`: that pre-approves writes there without a prompt.
- `Write(src/**)` and `Write(.planning/STATE.md)`: these do nothing. Claude Code
  accepts a `Write(path)` rule but never matches a call against it. So the STATE
  write still prompts in default mode, and nothing stops this skill writing
  `PLAN-NN.md`, `CONTEXT.md` or a file outside the source roots. That STATE is
  the only planning file it writes is an instruction.
- `Bash(... :*)` prefixes for dependency install (`npm install`, `npm ci`,
  `pnpm/yarn install`), build (`npm run build`, `go build`, `cargo build`,
  `dotnet build`, `make`) and run/test (`npm test`, `pytest`, `go test`/`go
  run`, `cargo test`/`cargo run`, `dotnet test`): pre-approve those commands
  (measured for `npm test`, which ran without a prompt in default and
  acceptEdits mode). A command that chains something after the prefix, such as
  `npm test && node -e ...`, is not pre-approved. They do not limit Bash to
  these prefixes: any other command runs wherever the session allows it. Prune
  the list to the stack the target project actually uses. `rm`, destructive git
  and `git push` are left out so they stay behind the `ask` rules above.

## Constraints

- All paths relative and portable. No absolute or home-directory references.
- Final pass/fail judging is gsd-verifier's job (via gsd-verify-work), not this
  skill's; tests run here are for building, not for the verification record.

## Command-table discrepancy to flag

The command table's `gsd-execute-phase` "Reads" cell lists `PLAN-NN.md, CONTEXT,
STATE` but not `VERIFICATION-NN.md`. Addressing a `needs_rework` loop requires
reading `VERIFICATION-NN.md`. Recommend updating that cell to include
`VERIFICATION-NN.md (on rework)` in a future ARCHITECTURE.md pass.
