# ResQShip

> **Every failed delivery deserves another chance.**
> AI-powered delivery rescue and Non-Delivery Report (NDR) management platform built for the Dellivery FDE Round 2 Challenge.

## Overview
ResQShip automates post-failure customer outreach within 30 minutes of a failed COD delivery attempt, converses naturally in **English, Hindi (Devanagari), Hinglish (Roman), and Tamil (Tamil script)**, validates recovery actions against deterministic logistics rules, writes idempotent updates back to the Dellivery TMS, and equips the operations desk with a real-time console for monitoring, human takeover, outbound voice escalation, and RTO savings analytics.

## Planning & Architecture Documentation (Phase 1)
All Phase 1 planning documents are located in the root and [`docs/`](file:///c:/Users/hp/Documents/ResQShip/docs/) directory:

- [discovery.md](file:///c:/Users/hp/Documents/ResQShip/discovery.md) — 2-page executive discovery summary
- [CHALLENGE.md](file:///c:/Users/hp/Documents/ResQShip/CHALLENGE.md) — Original challenge rules, constraints, and targets
- [PROGRESS.md](file:///c:/Users/hp/Documents/ResQShip/PROGRESS.md) — Phase-by-phase progress tracker
- [docs/DATASET_ANALYSIS.md](file:///c:/Users/hp/Documents/ResQShip/docs/DATASET_ANALYSIS.md) — Statistical analysis of the 2,000 NDR events & 300 sample conversations
- [docs/REQUIREMENTS.md](file:///c:/Users/hp/Documents/ResQShip/docs/REQUIREMENTS.md) — Mandatory (M1–M6) and Bonus (B1–B3) requirements
- [docs/REQUIREMENTS_TRACEABILITY.md](file:///c:/Users/hp/Documents/ResQShip/docs/REQUIREMENTS_TRACEABILITY.md) — Full requirement-to-task-to-test matrix
- [docs/PRODUCT_SPECIFICATION.md](file:///c:/Users/hp/Documents/ResQShip/docs/PRODUCT_SPECIFICATION.md) — End-to-end workflows and edge-case specifications
- [docs/TECH_STACK_DECISIONS.md](file:///c:/Users/hp/Documents/ResQShip/docs/TECH_STACK_DECISIONS.md) — Zero-budget stack justification
- [docs/SYSTEM_ARCHITECTURE.md](file:///c:/Users/hp/Documents/ResQShip/docs/SYSTEM_ARCHITECTURE.md) — Modular monolith & integration architecture
- [docs/TMS_INTEGRATION.md](file:///c:/Users/hp/Documents/ResQShip/docs/TMS_INTEGRATION.md) — Dellivery TMS Sandbox API, rate limiting, retries & idempotency
- [docs/NDR_BUSINESS_LOGIC.md](file:///c:/Users/hp/Documents/ResQShip/docs/NDR_BUSINESS_LOGIC.md) — Deterministic rules engine & decision tables
- [docs/AI_AGENT_ARCHITECTURE.md](file:///c:/Users/hp/Documents/ResQShip/docs/AI_AGENT_ARCHITECTURE.md) — Multilingual AI agent, tools, guardrails & PII redaction
- [docs/DATABASE_DESIGN.md](file:///c:/Users/hp/Documents/ResQShip/docs/DATABASE_DESIGN.md) — PostgreSQL/Supabase schema & ER diagram
- [docs/API_SPECIFICATION.md](file:///c:/Users/hp/Documents/ResQShip/docs/API_SPECIFICATION.md) — Internal REST API contracts
- [docs/UI_UX_SPECIFICATION.md](file:///c:/Users/hp/Documents/ResQShip/docs/UI_UX_SPECIFICATION.md) — Operations console & WhatsApp simulator UI/UX spec
- [docs/WORKFLOW_DESIGN.md](file:///c:/Users/hp/Documents/ResQShip/docs/WORKFLOW_DESIGN.md) — Automated outreach, 1-reminder policy, voice & escalation
- [docs/SECURITY_AND_RELIABILITY.md](file:///c:/Users/hp/Documents/ResQShip/docs/SECURITY_AND_RELIABILITY.md) — Auth, RLS, PII masking, STOP enforcement & reliability
- [docs/RISKS_AND_ASSUMPTIONS.md](file:///c:/Users/hp/Documents/ResQShip/docs/RISKS_AND_ASSUMPTIONS.md) — Risk register and mitigations
- [docs/IMPLEMENTATION_PLAN.md](file:///c:/Users/hp/Documents/ResQShip/docs/IMPLEMENTATION_PLAN.md) — Task-level roadmap (Phases 1–10)
