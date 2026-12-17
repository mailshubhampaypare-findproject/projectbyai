<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## 4-Agent Autonomous Operations (`projectbyai.com`)

This workspace runs a 4-agent team locally via Antigravity and 24/7 in the cloud via GitHub Actions (`.github/workflows/daily-4agent-ceo.yml` at 9:00 AM IST daily, even when the laptop is asleep):

1. **Agent 1 — Website QA, Code & Security Tester** (`agents/agent-1-qa-tester.mjs`, `.agents/skills/agent-1-qa-tester/SKILL.md`)
   - Audits frontend/backend code, missing JSX imports, build health, security vulnerabilities, live routes, form fields, and `/admin` workflows, plus Agent 3's code diffs. Sends QA reports to the CEO Agent.
2. **Agent 2 — Coordinator & Marketplace Uploader** (`agents/agent-2-coordinator.mjs`, `.agents/skills/agent-2-coordinator/SKILL.md`)
   - Reads date-wise folders synced from `/Users/shubhampaypare/Agent on work /projects/` (via `scripts/sync-agent-inbox.mjs`), packages source code + `README.md` + `SYNOPSIS.md` (viva doc) into a `.zip`, uploads thumbnail + screenshots, generates slug/title/card summary/HTML description/category/10 FAQs, and publishes to `/admin` Project Library at **₹49**.
3. **Agent 3 — Developer Agent** (`agents/agent-3-developer.mjs`, `.agents/skills/agent-3-developer/SKILL.md`)
   - Executes prioritized frontend/backend tasks assigned by Agent 4 in `agents/state/dev-tasks.json`, validates build (`npm run build`), rolls back on failure, and hands off to Agent 1 & CEO.
4. **Agent 4 — CEO & Manager Agent** (`agents/agent-4-ceo.mjs`, `.agents/skills/agent-4-ceo/SKILL.md`)
   - Orchestrates Agents 5, 2, 3, and 1 daily, assigns tasks, reviews QA/security & upload reports, tracks live Supabase KPIs, and generates Daily CEO Reports in `agents/reports/daily/`.
5. **Agent 5 — Human Project Content Writer & Visual Thumbnail Designer** (`agents/agent-5-creative.mjs`, `.agents/skills/human-project-content-writer/SKILL.md`)
   - Reads the complete project folder (`research-report.md`, `README.md`, `SYNOPSIS.md`, dependencies & source files), captures live app screenshots (`screenshot-*.png`), writes natural student-focused project copy (zero AI clichés or em/en dashes), collaborates with the SEO Agent (Agent 6) on titles/meta/keywords/internal links, and creates a unique non-repeating 1280×720 `<slug>-thumbnail.png` before handing off to Agent 2.
6. **Agent 6 — Daily SEO Expert Agent** (`agents/agent-6-seo.mjs`, `.agents/skills/seo-expert/SKILL.md`)
   - Crawls `projectbyai.com` daily (`robots.txt`, `sitemap.xml`, `/llms.txt`, and all public/project/blog pages), audits Technical SEO, On-Page SEO, Keyword opportunities, Structured Data (JSON-LD), AEO/GEO/LLM readiness, reports to Agent 4 (CEO), and triggers CEO task assignments for Agent 3 (Developer) and Agent 5 (Creative).
