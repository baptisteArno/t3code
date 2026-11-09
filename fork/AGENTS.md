# Agents in this fork

This checkout is a personal fork; [README.md](README.md) says how a change lands. It has no pull
requests: where a skill or the root AGENTS.md says to open, file or babysit one, landing is the push
below.

- When the user says commit, land, ship, merge or deploy, a change is done only once it is on
  `origin/custom-nightly`. Those words are the ask to push. Commit, fold or add it as
  [Adding a change](README.md#adding-a-change) says, run `vp run check:changed <upstream tag>`, and
  push with the lease, without asking again. A commit left on a `t3/*` branch is unfinished work.
- Pass `--timeout 3000` to that `check:changed`: against the upstream tag it covers every divergence,
  and its tests run past the default 900 seconds and are killed.
- Report the commit as it stands on `custom-nightly`, and say the build carrying it comes with the
  next 06:00 run or `fork/nightly.sh --next`, started from a T3 Code thread on the Macbook.
- Skip the root AGENTS.md [Evals](../AGENTS.md#evals) step: don't run `evals/` or add cases for
  changes to model-facing text such as tool descriptions, and don't ask for an API key to run them.

## Personal changes

- For a private feature explicitly scoped to one client, the upstream parity checklist is an impact check. Implement the requested client and verify affected shared contracts, remote behavior and existing clients. Explain any intentional difference. Keep upstream parity for shared features and upstream contributions.
- Resolve conflicts with upstream style defaults using project evidence. Get approval before changing scope, compatibility, security or delivery boundaries. Keep the live-install and process safeguards in force.
