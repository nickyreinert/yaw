# Tasks

## How to work with this file

1. Work in priority order: P1 = safety/correctness first; P2 = reliability, performance and maintenance. Move selected work to Active as `in progress`, retaining a resume point.
2. Include a suggested model tier and reasoning effort. Add a regression check for the reported behavior. Move completed and validated tasks to TASKS.archive.md.
3. Archive superseded tasks with the reason and the ID of the task carrying any remaining work.

## Active
### T-047 Verify Copilot CLI output replacement — blocked
- **Brief:** Capture a real Copilot CLI hook payload and verify whether `modifiedResult` replaces tool output. Record the payload and observed behavior.
- **Priority:** P2
- **Model / effort:** middle tier (Sonnet) · effort: medium
- **Spec:** kickoff/16-compact-output.md §4 L2 and §8
- **Resume point:** Run the replacement check when Copilot CLI is available.
- **Journal:**
  - 2026-11-18 Claude Code coverage is already recorded in test/fixtures/claude/ for Bash, Bash failure (PostToolUseFailure), Grep, Read and WebFetch (0edf9e0).
  - 2026-12-02 2026-12-02 still blocked: Copilot CLI is not installed here; no payload captured, nothing faked

### T-086 Setup spec prompt makes assumptions - add a clarify-first rule — in progress (90 %)
- **Priority:** P1
- **Model / effort:** sonnet · effort: medium
- **Resume point:** User: run one real setup chat, then just task done T-086
- **Journal:**
  - 2026-11-21 Setup prompts: the interview and foundation prompts now say do not assume and ask at the smallest doubt, one question at a time; setup-api test updated; focused setup tests 18/18. Full just check not run.
  - 2026-11-25 Wording confirmed in core/lib/setup-prompts.js; setup-api test passes; just check: no setup-api failures. Real-chat review still pending (manual)
  - 2026-12-02 2026-12-02 only the manual real-chat check of the clarify-first wording is pending (not run by the agent); setup-api test and focused setup tests pass in the full run

## Backlog
- T-062 Fix sync-check (map-check) — 2026-12-02: code map refreshed (stale sections, .agents area, all placeholder descriptions written); map-check passes. Still open: .claude/settings.json drift (committed Chrome-domain permissions differ from the generated file; user decides whether to move them to .claude/settings.local.json or restore the generated file) and three decision warnings (missing references in ADR-0133, ADR-0063, ADR-0097, fixable only by superseding)
  priority: P2
  model: low tier (Haiku) · effort: low
  acceptance: just sync-check exits 0
- T-063 Fix toolchain and setup failures in profile smoke tests — 2026-12-02: JAVA_HOME, npm edgesOut and PHP Bref (symfony/yaml pin bumped to 7.4.25) no longer fail; remaining: Rust tests fail because the local Homebrew rustc aborts (dyld symbol missing from llvm 23.1.5; brew reinstall rust)
  priority: P2
  model: middle tier (Sonnet) · effort: medium
  acceptance: fix failures or skip with a clear reason when a toolchain is missing. After setup succeeds, rerun the verification and next-steps assertions in test/composition.test.js and test/profiles.test.js (from T-060).
- T-064 Shorten just check (about 13 minutes) — the smoke tests dominate; decide whether to split them into a separate recipe
  priority: P2
  model: middle tier (Sonnet) · effort: medium
  acceptance: default just check finishes in minutes; smoke tests run on request
- T-065 Show "Module not enabled" for Tasks when the Task List module is off — with the Task List module not activated, TASKS.md is still parsed and reports a format error (TASKS.md:14: expected a task heading) instead of a "Module not enabled" state
  priority: P2
  model: middle tier (Sonnet) · effort: low
  acceptance: with the Task List module off, Tasks shows "Module not enabled" and TASKS.md is not parsed; regression test added
- T-066 Web Apply on an existing project shows kickoff next steps — after enabling modules and confirming Apply, the web UI returns to Settings but shows the Interview's finished step with first-setup next steps (concept, coding agent, apply log), though the project is already set up; Apply on an initialized project should show only what changed, no kickoff; switching Settings/Interview afterwards stays stuck on the finished step
  priority: P1
  model: middle tier (Sonnet) · effort: medium
  acceptance: after Apply on an initialized project no first-setup next steps appear; switching Settings and Interview works normally; regression test added
- T-067 Reload the project tab automatically after Apply — after Apply the banner "setup changed on disk, reload the project tab" appears and the user must reload by hand; the tab should refresh itself (keeping the current view) and show no banner for the user's own Apply
  priority: P2
  model: middle tier (Sonnet) · effort: medium
  acceptance: after Apply the project tab shows the new state without a manual reload; a change made outside the web UI still shows the banner or reloads; test added
- T-068 Merge the Compact settings into one Coding assistance section — "Which parts of compact output do you want?" sits in its own section "Compact" while the "Compact tool output active" container sits at the bottom under Coding assistance; both belong in Coding assistance, in one container
  priority: P2
  model: middle tier (Sonnet) · effort: low
  acceptance: one Coding Assistance card titled "Compact Output" contains the activation control and independent output options in Settings and Interview. Its subtitle describes shortening common tool output. Explain the two options in plain language and give technical detail in the right-hand help. Rename the unrelated Collaboration display toggle to "Details". Use the shared multi-select control from T-069 and add a regression test.
- T-069 Design a consistent settings UI system — checkboxes, switches, radios and selects all look different for the same job (enable, disable, choose, switch); card rows use 1, 2 or 3 columns at random and a lone card (for example Expert under Layperson/Intermediate) spans the full width; sections inside a tab have no visual distinction; define one control per interaction type, one card grid (columns, equal widths), one spacing scale (margin, padding, gaps) and a section container style, and show a wireframe first
  priority: P1
  model: top tier (Astra/Opus) · effort: high
  acceptance: obtain user acceptance of a wireframe or clickable example and link it from the UI/UX foundation. Define equal card widths, shared spacing, and visibly distinct controls for single-select, independent multi-select, and on/off. Align title, Personal/Team switch, and choices across cards even when a title wraps.
- T-070 Apply the settings UI system to workspace Settings and Interview — replace the individual controls, card grids and section containers with the shared components from T-069; check every section (communication style, coding assistance, tools, workflow) at narrow and wide widths; after T-069
  priority: P1
  model: middle tier (Sonnet) · effort: high
  acceptance: rename the browser interview step to "About Your Agent". Put Personal/Team directly under each applicable setting title, including Experience, and keep the choices aligned across cards with wrapped titles. Visually group GitHub and Tasks under Collaboration, and Coding Style, Advanced Coding Rules and Coding Assistance together, followed by a separate Review Subagents group. Remove the redundant Git/GitHub icon. Put the Unit Tests switch below its title and align its icon size and Core label with the other cards. Add layout checks for shared components, equal-width grids and spacing at narrow and wide sizes.
- T-071 Make Global settings and presets use the workspace settings layout — Global settings first picks a setting or preset and then shows four tabs (About you, Communication, Tools, Workflow) in a different layout, size and placement than the workspace settings (one page with sections); both should look and behave the same, with the preset picker as the only addition; after T-069
  priority: P1
  model: middle tier (Sonnet) · effort: high
  acceptance: Global defaults and presets render the same sections, components and alignment as workspace Settings; the tab layout is gone or matches the workspace navigation; test added
- T-072 Personal/team switch in Global defaults and presets — when editing defaults or presets in Global settings, each setting needs the same personal or team choice as in the workspace settings (T-027); after T-071
  priority: P2
  model: middle tier (Sonnet) · effort: medium
  acceptance: each switchable setting in Global defaults and presets shows the Personal/Team switch with the same warning as the workspace form; the choice is saved with the preset; test added
- T-058 Personal presets repo (later) — decide whether presets and defaults live in a separate settings-only git repo; today `yaw sync` pushes them to a git target manually and presets and profile always live in HOME, so YAW_HOME does not move them (core/lib/user-store.js:17-23); open: live store or snapshot, shared vs project-specific presets, automatic pull on new projects
  priority: P3
  model: middle tier (Sonnet) · effort: medium
- T-074 Custom additions to AGENTS.md
  priority: P2
- T-076 Migrate legacy setup presets and cover upgrades
  priority: P1
  model: sonnet · effort: high
  spec: kickoff/02-setup-flow.md
  acceptance: Reproduce Invalid answer for arch.language and Unknown answer key with legacy fixtures. Map known legacy values and renamed keys, preserve valid choices, and explain unsupported fields without discarding the preset. Test preview and load before and after yaw update, including repeat upgrades. Preserve validation for new data.
- T-077 Keep browser interview depth independent of presets
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Select All, switch between saved presets and New setup, and continue through the interview without changing depth. Only the depth control changes it. Repeat with Quick and Basic and add a regression test. Update the browser prefill contract in ADR-0043 when implemented.
- T-078 Review and retire the generic approval frequency question
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Verify what user.autonomy actually configures for each adapter. Plan removal of the generic onboarding question under ADR-0079, with native permission settings for tool approvals and project instructions for concrete confirmation boundaries. Keep old answers and presets readable, and verify that existing permissions and safeguards are preserved.
- T-079 Make purpose an opt-in detail on the existing Git project step
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Follow T-075 and ADR-0137. Show Team as the main question and explain that YAW detected an existing Git project. Offer an explicit way to add or view a purpose. A blank purpose lets the user continue and preserves the README. Fresh projects still require a purpose.
- T-080 Suggest the existing project language in Architecture
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Reuse the bounded filename and manifest-name evidence from ADR-0066. A Python repo surfaces an editable Python suggestion with its source. Mixed, unsupported or uncertain evidence leaves the choice open. Saved and explicit answers win. Test that detection leaves Destination undecided and avoids reading source or secret contents.
- T-081 Clarify where Coolify fits in Destination
  priority: P3
  model: haiku · effort: low
  spec: kickoff/02-setup-flow.md
  acceptance: Identify Coolify under Server in the Architecture help. Explain that it deploys containers to connected servers. Keep Support Docker in Architecture. Verify that Python with Server still maps to the existing Python profile.
- T-082 Default GitHub integration on for a detected GitHub remote
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Suggest Yes for first-time setup when the workspace has a GitHub remote. Explicit saved and user choices win. Preserve ADR-0047 for local Git and non-GitHub remotes. Add tests for HTTPS and SSH remotes and Git worktrees. Detect remotes locally without GitHub authentication.
- T-083 Decouple GitHub checks, project management, and task storage
  priority: P1
  model: sonnet · effort: high
  spec: kickoff/02-setup-flow.md
  acceptance: GitHub CI and project management can be enabled or disabled independently. CI works without issue forms, and either GitHub feature can coexist with local-only TASKS.md. GitHub-only and mirrored task storage remain available with GitHub integration. Require an issue-backed workflow only when choosing No change without an issue. Test the combinations and preservation of saved selections.
- T-084 Derive review and comfort activation from selected options
  priority: P2
  model: sonnet · effort: high
  spec: kickoff/02-setup-flow.md
  acceptance: Enable review when any reviewer is configured and Comfort when any feature is selected. Remove their redundant master switches. Warn and Block remain editable up front, and the push gate takes effect only when a reviewer is required on push. Test first selection, last deselection and saved settings.
- T-085 Make preset saving an opt-in on Review and Apply
  priority: P2
  model: sonnet · effort: medium
  spec: kickoff/02-setup-flow.md
  acceptance: Show an unchecked Save as preset checkbox and Apply as the main action. Replace the standalone Save draft and Save preset buttons on this step. Save a preset only by explicit opt-in on a successful Apply and report any save error separately. Existing drafts and presets remain loadable. Cover cancel, failed Apply and both checkbox states.
- T-088 Kotlin/Java profiles: engineering.md stack rule names a source folder (java/) that does not match where the profile scaffold puts code; check which location setting is used
  priority: P2
  model: sonnet · effort: medium
- T-089 Tasks: read-only state follows manifest tasks.mode, not the TASKS.md notice (ledger.js requireLocal, tasks.js:69)
  priority: P1
  model: sonnet · effort: medium
- T-090 Tasks: github-to-local mode switch strips the read-only notice and converts #n ids to T-nnn (#n), or warns
  priority: P2
  model: sonnet · effort: high
- T-091 yaw-hook: warn instead of silent exit when node is not on PATH; fall back to nvm default and ~/.local/bin
  priority: P1
  model: sonnet · effort: medium
- T-092 PTY test (modules/github/tests/github.test.js:292) times out under the agent sandbox with Python 3.9; verify in a normal terminal, fix or skip with a reason, and de-flake test/server-mode.test.js background host (connecting vs connected)
  priority: P2
  model: sonnet · effort: medium

## Done → TASKS.archive.md
