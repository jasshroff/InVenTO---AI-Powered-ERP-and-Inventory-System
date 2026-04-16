# Antigravity Global Rules

This file is automatically read by Antigravity agents when operating within this workspace. Agents **must** follow these instructions at all times.

## 1. Collaboration & Parallelism
- **Check State:** Always review documentation artifacts (`AGENTS.md`, `TASK.md`, or architecture documents) before attempting major architectural refactors.
- **Isolation Scope:** Limit your modifications to your assigned task instructions. Be mindful of potential file overlap if other agents are working in parallel (e.g., via duplicate workspaces or worktrees).
- **Communication:** If structural changes to the codebase are made that affect other agents, ensure you log those decisions in the relevant markdown files.

## 2. General Code and Development Standards
- **Language/Frameworks:** Maintain the existing stack (e.g., React, Node/Express, etc.) and ensure package management uses the currently active manager (e.g., npm or yarn consistently).
- **Styling:** Adhere to established styling and formatting patterns (e.g., Tailwind conventions, responsive design). Do not implement new styling patterns without consulting the plan.
- **Refactoring:** Do not remove functionality when refactoring to improve code structure. Ensure previous comments and documentation within the code are preserved unless explicitly told otherwise.

## 3. Orchestration
- If designated as a **Coordinator Agent**, prioritize updating `.md` tracking files before writing extensive logic code. 
- Ensure that you accurately assess what was successfully implemented and update the user promptly.


