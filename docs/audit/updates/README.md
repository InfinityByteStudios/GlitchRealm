# GlitchRealm audit updates

Keep audit reports and follow-ups in `docs/audit/updates`, outside the
published site. The static build's published top-level allowlist excludes
`docs/`. Do not copy these reports into a public site directory or attach them
to a public issue. If this repository is publicly accessible, store sensitive
reports and the register in a restricted repository instead.

## Register

| Date (UTC) | Scope | Baseline revision | Report |
| --- | --- | --- | --- |
| 2026-12-25 | Security and performance baseline | `1457d465` + local checkout state | [HTML report](./2026-12-25-security-performance.html) |
| 2026-12-26 | Game-management Neon verification follow-up | `2bacee13` + dirty local checkout | [HTML report](./2026-12-26-neon-verification-follow-up.html) |

## How to add a report

1. Save each report as `YYYY-MM-DD-<scope>.html` and add it to the register.
   Use UTC dates. Name a same-day follow-up with a distinct scope suffix.
   Preserve earlier reports as dated snapshots.
2. Copy the structure and embedded stylesheet from the latest report. Pair
   the report title with the release recommendation in the masthead and link
   from that recommendation to the relevant findings. Keep summary links
   compact and align severity and finding IDs in a separate column on wide
   screens. Use a standalone HTML document with semantic headings, responsive
   contents navigation, readable print styles, and no remote fonts, scripts,
   or analytics. Include `<meta name="robots" content="noindex, nofollow">`
   (not access control). Use the `frontend-design` skill only when requested;
   it is not required to reuse the template.
3. State the exact revision and whether the checkout was clean, the
   environment and tools, the deployment surfaces examined, and what was not
   verified. Record the audit date, not the last edit date.
4. Use the required sections below. Link evidence using paths relative to the
   report, and put source line numbers in the link labels. Never include
   credentials, private user data, or exploit payloads.
5. Verify the HTML, its internal anchors and its source links. Preview at
   desktop and mobile widths: only wide tables should scroll horizontally,
   and keyboard users must be able to reach those tables and follow the
   contents links. Keep reports out of site builds. On a follow-up, record
   what changed, keep each original finding ID and link the audit that opened
   it. Add IDs only for new findings.

## Required sections

| Section | Include |
| --- | --- |
| Summary | Release recommendation, top risks, and status at the time of audit |
| Security | Findings sorted by priority, with concrete code/config evidence and remediation |
| Performance | Benchmarks and assumptions, then bottlenecks and recommended changes |
| Verification | Commands or checks, what passed/failed, and any data or environment limitations |
| Remediation plan | Ordered work, owners or suggested ownership, and measurable acceptance criteria |

### Finding record

Use `SEC-NNN` or `PERF-NNN` in the heading and a matching lowercase HTML anchor.
Do not reuse an ID for a different issue.

- **Title and priority:** P0 = immediate containment, P1 = next release or
  sprint, P2 = schedule after higher priorities, P3 = improvement to track.
  Scanner severity is separate from project priority.
- **Evidence level:** Measured (checked directly), Source-confirmed (clear
  from repository code/config, not necessarily confirmed deployed), or Needs
  verification (depends on platform configuration or missing evidence).
- **Status:** Open, Mitigated, Fixed and verified, or Accepted. Record a
  dated owner decision for accepted risks.
- **Evidence, impact, recommendation, verification:** State what is known,
  which conditions affect impact, what to change, and what will demonstrate
  the fix. Label user-facing impact as unmeasured unless supported.
- **Measurement details:** Report route, build/environment, tools, cache
  state, throttling, run count and units as applicable. Keep local lab
  results, artifact sizes, and production telemetry separate. If there is no
  comparable baseline, say so; do not claim an improvement.

## Rollout for the 2026-12-25 remediation

The report is not complete until the deployed behavior is verified. Apply these
checks in a preview project first; no live deploy or migration was run during
the local remediation.

1. Before deploying the Firebase rules, provision approved staff with the
   existing Firebase Auth custom claims: `admin: true` or `developer: true`.
   Merge with their existing custom claims. Have an approved staff member sign
   in and confirm access, and confirm a revoked account loses it. The admin
   login still uses the configured UID list as a login hint; server authorization
   comes from claims, not from that list.
2. With authorized Firebase Admin credentials, run the read-only inventory:
   `node backend/firebase/functions/migrate-public-submissions.js --project PROJECT_ID`.
   Review the count before adding `--apply`. Applying it moves known private
   fields out of published submissions. Verify the anonymous reads and inspect
   for any private fields outside the known migration list. A designated
   `developerEmail` stays public. Purge older public copies if needed.
3. Ensure the form integration supplies the configured submission key and
   that the Netlify function has its Firebase service account. Send uploaded
   PNG, JPEG, or WebP data, or use an existing GlitchRealm cover URL. Deploy
   the Functions that publish submissions and count comments before enabling
   the matching rules and frontend. Test posting, moderation, votes, and
   notifications on staging. Check the historical vote totals if the site
   needs an exact count from before atomic voting.
4. Verify takedowns in staging for verified game paths, legacy aliases, JSON
   snapshots, redirects, cached responses, and a simulated outage. Check
   whether older deploy URLs are externally reachable and purge or restrict
   them when necessary.
5. Confirm the player works on actual domains and on signed-in and signed-out
   sessions. Measure cold/warm edge TTFB, mobile field LCP/INP/CLS, and click to
   playable on a supported low-end machine. The existing Godot release lacks
   its editable project/export inputs in this repository; a smaller custom
   export needs those inputs.
