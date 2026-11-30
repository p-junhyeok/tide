# Design
## Source of truth
Active · 2026-11-24. New standalone local-first product. Evidence: conversation's data-to-mart-to-AI workflow, n8n/Airflow interaction reference, Docker-only launch requirement. No prior app or visual assets.
## Brand
Tide: calm, precise, approachable engineering workbench. Show real states and data provenance. No fabricated metrics, fake connected clouds, decorative charts, or fake AI responses.
## Product goals
Connect sources (files, HTTP, databases, user crawlers), model them with SQL into marts, turn marts into a confirmed knowledge graph with lineage, and serve it to chatbots over MCP. First-use success: launch Docker, run the sample, browse the graph and ask a question that comes back with sources. Non-goals: multi-user auth, distributed executors, sandboxing untrusted code, all SaaS connectors.
## Personas and jobs
Primary: PM/analyst who reads SQL but barely codes, connecting company data to a chatbot. Secondary: solo data engineer managing crawlers and schedules; AI app developer consuming the MCP tools. Korean UI, English technical identifiers.
## Information architecture
Workflow editor (default) with source/model/graph nodes, schedules and calendar, run history, datasets with SQL console, knowledge graph (entities + lineage), source management (connections, uploads, crawlers), AI studio (chat, LLM settings, MCP guide).
## Design principles
Progressive disclosure; expose one clear primary action per screen. Make unsupported capabilities explicit. Editing never silently changes an existing execution snapshot. Autosave positions only on explicit save; show unsaved state.
## Visual language
White work surfaces on cool gray #f5f7f9; ink #182b35; emerald #098d77; navy #14252e sidebar. Mint highlight; blue sources, amber transform, violet AI. System sans Korean; 16px body, 14px controls, 12–13px secondary metadata only. Soft 8–14px corners; fine borders; sparse shadows. Use a real execution calendar with text tooltips and no fabricated history. Use small inline SVG icons and a dot-grid workflow canvas. No stock images needed.
## Components
Sidebar nav; compact breadcrumbs; workflow header; stage cards; draggable canvas node; SVG dependency edge; accessible dialog/drawer; status badge; data table; code/log panel; toast live region. CSS tokens owned in public/styles.css.
## Accessibility
Native buttons, labels, tables and dialogs; visible focus; icon-only buttons have names; keyboard Escape closes dialog. Nodes selectable by keyboard and have non-drag auto-layout. Status accompanied by text. Respect prefers-reduced-motion.
## Responsive behavior
Desktop persistent 216px sidebar. Below 1100px compact icons sidebar and optional node palette. Below 760px bottom nav, stacked header, scrollable canvas/table, full-width drawer. No page-wide horizontal overflow.
## Interaction states
Initial data includes a sample definition and no fabricated execution history. Empty runs/datasets provide run-sample CTA. API errors preserve editing state. Run progress is clearly labeled only while a real request is pending; completed nodes use returned backend states. Buttons disable while request is pending. Configured cloud ≠ live connection. Data-tool answers ≠ LLM output.
## Content voice
Concise Korean, verbs for actions, clear error recovery. Distinguish demo/sample input from real backend execution. No implementation jargon in main flow unless needed for a user decision.
## Implementation constraints
Vanilla browser modules without a build step, Node 24+, Node HTTP server. Runtime dependencies: @duckdb/node-api (warehouse) and @anthropic-ai/sdk (Claude provider). State and secrets in JSON files, data in DuckDB, Docker volume. Real browser review plus node tests and API smoke. No publishing.
## Open questions
- [ ] Which production cloud and orchestration adapter first? Owner: user; no block on local MVP.
- [x] LLM provider: pluggable (Anthropic, OpenAI-compatible, Ollama) with rule-mode fallback; agents connect over MCP. Decided 2026-11-30.
