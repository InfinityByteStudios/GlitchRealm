# GlitchRealm audit updates

Keep audit reports and follow-ups in `docs/audit/updates`, outside the
published site. The static build's published top-level allowlist excludes
`docs/`. Do not copy these reports into a public site directory or attach them
to a public issue. If this repository is publicly accessible, store sensitive
reports and the register in a restricted repository instead.

## Register

| Date (UTC) | Scope | Baseline revision | Report |
| --- | --- | --- | --- |
| 2026-12-25 | Security and performance baseline | `1457d46513530e5dd6541cded7726183b6552f62` + local checkout state | [HTML report](./2026-12-25-security-performance.html) |
| 2026-12-26 | Game-management Neon verification follow-up | `2bacee13b4e657a01e9c53f71ec79be44d085cc9` + dirty local checkout | [HTML report](./2026-12-26-neon-verification-follow-up.html) |
| 2026-12-26 | Game-player origin compatibility | `72ef6a848ff3a16184242a49196256a8e6442c3c` (`main`) | [HTML report](./2026-12-26-game-player-origin-compatibility.html) |

## How to add a report

1. Save each report as `YYYY-MM-DD-<scope>.html` and add it to the register.
   Use UTC dates. Name a same-day follow-up with a distinct scope suffix.
   Preserve earlier reports as dated snapshots.
2. **Use the first report, `2026-12-25-security-performance.html`, as the
   mandatory canonical template.** Copy its complete reusable structure,
   embedded stylesheet, masthead, contents navigation, summary, security,
   performance, verification, remediation plan, and footer. Do not omit a
   section or header field because the report is narrower. Replace its
   report-specific findings, dates, measurements, and conclusions with facts
   for the new report; never copy claims that were not reverified.
3. Every report must include all of these masthead fields: report title,
   status, classification/scope, audit date in UTC, release recommendation,
   baseline branch and **full 40-character commit hash**, checkout state
   (clean or dirty, with relevant local changes stated), and **Review model**
   copied exactly from the model used. If a value cannot be established, say
   `Not recorded` and explain; never shorten a commit hash or infer a model
   from another report. If production/deployed code differs from the checkout,
   record both full revisions and identify which one each describes.
4. State the environment, commands/tools, deployment surfaces examined,
   scope exclusions, and what was not verified. Record the audit date, not
   merely the last edit date. Keep the release recommendation consistent with
   the verification evidence and open remediation items.
5. Use every required section below. In each section, include the listed
   information or an explicit `Not measured`, `Not assessed`, `Not run`, or
   `Not applicable` statement with a reason. Link evidence using paths
   relative to the report, and put source line numbers in link labels. Never
   include credentials, private user data, or exploit payloads.
6. Verify the HTML, its internal anchors, and all local source links. Preview
   at desktop and mobile widths: only wide tables should scroll horizontally,
   and keyboard users must be able to reach those tables and follow the
   contents links. Keep reports out of site builds. On a follow-up, record
   what changed, keep each original finding ID and link the audit that opened
   it. Add IDs only for new findings.

## Mandatory masthead and summary fields

- **Masthead:** status badge, report classification, title, UTC audit date,
  baseline/revision and checkout state, review model, and a release
  recommendation.
- **Summary:** audit scope and exclusions, top risks, overall status, key
  evidence, open limitations, and a compact at-a-glance navigation.
- **Review model:** copy the exact model label from the work being reported.
  `GPT 6 Luna` is the recorded model for the game-player and Neon follow-ups;
  do not apply it to a different report unless it is actually the model used.

## Required sections

| Section | Include |
| --- | --- |
| Summary | Scope and exclusions; release recommendation; top risks; status at the time of audit; full baseline and checkout state |
| Security | Findings sorted by priority, concrete code/config evidence, impact, status, remediation, verification, and sources; explicitly state if security was not assessed |
| Performance | Benchmarks and assumptions, routes/build/environment, tools, cache/throttling/run count/units as applicable; bottlenecks and recommended changes, or an explicit statement that no measurements were taken |
| Verification | Each command/check and result; failures and warnings; production vs local coverage; data, credential, tool, and environment limitations; what remains unverified |
| Remediation plan | Ordered work, status, owners or suggested ownership, and measurable acceptance criteria |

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
