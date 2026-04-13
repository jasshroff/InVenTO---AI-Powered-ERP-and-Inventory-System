# Gemini System Configuration

This document specifies environmental and contextual standards for Google DeepMind's Gemini / Antigravity agents orchestrating within this codebase.

## Workflow Alignment
- **Agile Parallelism:** This project supports multiple AI agents checking out tasks simultaneously. When engaged in code construction, Gemini models should expect isolation strategies (like separate Git worktrees) as outlined in `AGENTS.md`.
- **Coordinator Checks:** Agent actions should synchronize with any existing coordination files. If you are operating as a developer agent, do not overwrite orchestration metadata without validation.

## Tool Utilization
- **Context Search:** Gemini should utilize `grep_search` and `list_dir` heavily to orient itself within isolated worktrees.
- **Reporting:** Always provide clear summaries of completed segments referencing the `AGENTS.md` and `.antigravity/rules.md` directives to ensure cross-agent compliance.

By integrating these rules, Gemini seamlessly harmonizes with human collaborators and supplementary agent instances.
