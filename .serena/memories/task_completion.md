# Completion checks
- For application/infrastructure changes, run appropriate Makefile checks; make check runs the full local suite. Documentation-only edits need reference/config/whitespace checks, not cloud deployment.
- For authorized deployed changes, check intended environment drift and smoke tests; do not treat an old success as a fresh check.
- Reconcile affected memories under `mem:memory_maintenance`: replace stale claims and delete obsolete context, retaining unresolved work and evidence links. Run serena memories check.
- On the "commit" workflow (see AGENTS.md), finish AI_LOG.md and hand off to Orca bot "bot:Commit Workflow"; when executing directly (as Commit Workflow or on explicit override), push and watch triggered GitHub Actions CI/deploy runs until completion and report the final outcome.
- Finish the current AI_LOG.md entry with actual changes, checks and limits.
