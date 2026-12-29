# GlitchRealm Analytics implementation

## Scope and implementation status

Use only GA4 property `properties/571813493` (GlitchRealm), web stream `16640455434`, Measurement ID `G-736NXB5SK6`, and Google Cloud project `glitchrealm-analytics`. The local MCP uses user OAuth Application Default Credentials; production reporting must not use those credentials. The architecture is **public main site → Google tag → GA4 → Data API → future Admin Portal**. GA4 is the collection and reporting engine. This spec supersedes the earlier proposal's event and parameter names. Phase 3 was validated locally. The implementation can be merged for Legal Center review while the checked-in [release gate](../../config/analytics-release.json) remains off. A repository-triggered build cannot enable this sender with that gate off, even if the Netlify flag is already present. Merging for review is not approval to collect data. Admin Portal implementation remains out of scope.

| Configuration | Phase 1 outcome |
| --- | --- |
| Admin and Data APIs | Verified with read-only calls scoped to GlitchRealm. |
| Enhanced measurement | Admin API verified form interactions, site search, outbound clicks, file downloads, and browser-history page views are **off**. Enhanced measurement, scrolls, video engagement, and standard initial page views remain on. Email redaction is on; query parameter redaction is off. |
| Event rules | No GA4 web-stream create/edit rules were observed in the baseline. No new rules were created. |
| Custom definitions | Admin API and MCP Data API metadata show eight event-scoped dimensions and one event-scoped metric: **Player Open Duration**, `player_duration_seconds`, unit **Seconds**. Standard permits 50 event-scoped dimensions and 50 custom metrics. |
| Key events | Built-in `purchase` left unchanged; confirm its purpose separately. No new key events until the underlying integrations are verified. |
| Internal traffic | The owner confirmed both exact-match IPv4/IPv6 rules and an **Active** Internal Traffic exclusion for `traffic_type=internal`. The stream and property were verified with the Admin API; the rule values and filter state are not exposed by this MCP/Admin client. Do not infer activation from missing Data API rows. |
| Preview traffic | Observed on a branch-preview hostname historically. The new sender checks the exact production origin before loading Google, and reports can filter historical rows by hostname. |

The [official MCP](https://developers.google.com/analytics/devguides/MCP) can create event-scoped custom dimensions, key events and property annotations. It cannot send events, create custom metrics, configure IP rules or data filters, change enhanced measurement or stream settings, configure GTM, or edit/remove existing definitions. Check existing definitions and [quota information](https://support.google.com/analytics/answer/14240153) before any future writes. Keep user and item scopes unused unless a specific report later requires them.

## GA4 operator runbook: internal traffic first

This is the maintenance and recovery runbook, not a request to recreate the active configuration.

1. In **GA4 → Admin → Data streams**, verify the property and open the GlitchRealm web stream above. Choose **Configure tag settings → Show all → Define internal traffic → Create** only when a replacement rule is needed.
2. Enter rule name **GlitchRealm Internal Traffic** and `traffic_type` value `internal`. Add two conditions, each with **IP address equals**: one for the exact public IPv4 and one for the exact public IPv6 privately supplied by the owner. The conditions match either address. Save the rule. Do not copy addresses into code, instructions, ticket text, screenshots, or this guide. Do not add a subnet.
3. Go to **Admin → Data collection and modification → Data filters**. Inspect existing filters first. Reuse an existing Internal Traffic exclusion only if it matches `internal` and can remain in **Testing**; do not add a competing duplicate or change an existing Active filter without approval. Otherwise choose **Create filter → Internal Traffic**, name it **GlitchRealm Internal Traffic**, select **Exclude**, set `traffic_type` to `internal`, choose **Testing**, and save. Testing classifies matching events but does not exclude them.
4. In **Explore → Free form**, add **Test data filter name** and **Event name** as rows and **Event count** as the value. Filter on the exact saved test filter name. The Data API equivalent is `testDataFilterName` plus `eventName` and `eventCount`, scoped to the property. After Google's documented processing delay (24–36 hours), check ordinary owner activity from each address in separate known time windows and compare with normal nonmatching traffic. Do not generate artificial production visits. A combined filter row alone does not prove both addresses matched. If an address has no qualifying activity or IPv6 has rotated, mark that address unverified.
5. Leave the filter in **Testing** until both matches are confirmed and the owner explicitly approves setting it to **Active**. Active exclusion applies to all matching incoming events, not specific pages or event types. It does not erase historical data; excluded future data cannot be recovered. If an address changes, update only its exact row in **Define internal traffic** and verify the new match. Replace a rotating IPv6 address rather than broadening it to a subnet without approval.

See [Google's internal traffic instructions](https://support.google.com/analytics/answer/10104470). Review a separate [Developer Traffic filter](https://support.google.com/analytics/answer/13296662) under **Data filters → Create filter → Developer Traffic → Exclude → Testing** when debug-mode validation is available; activate only after separate approval. A developer filter covers debug traffic, and the IP filter covers only the configured addresses. Neither catches arbitrary AI agents, and neither reduces Netlify charges for ordinary site requests.

## Main Site AI: event and delivery contract

Phase 2 uses one direct Google tag with an explicit measurement ID. The public build no longer inserts the standalone GTM bootstrap, and the duplicate Firebase Analytics initializers were removed from main-site pages without altering Firebase app/auth behavior or the unrelated Analytics property. The official Google tag still provides the standard page view, engagement, acquisition and device data. Custom event requests are sent only to the explicit GlitchRealm destination.

**Verified stream safeguards:** Keep automatic form interactions, site search, outbound clicks, file downloads, and browser-history page changes off. Creator links can contain query strings, and this static multipage integration emits one initial page view with a sanitized canonical URL. The trailer renderer rebuilds approved provider URLs with validated public video IDs and fixed query parameters; re-review video capture if another embed source is introduced. Do not broaden captured data without reviewing consent and payload handling. Raw campaign parameters are not forwarded by custom code; verify campaign attribution against the approved tag configuration rather than forwarding arbitrary query text.

### Release and rollback

1. Keep [the checked-in release gate](../../config/analytics-release.json) at `"approved": false` while Legal Center reviews the implementation. The five disabled Enhanced Measurement settings and the duration metric were verified; do not change the Active internal filter or mark new key events.
2. Finish and verify the Legal Center handoff below, and obtain the owner’s explicit activation approval. In [Netlify’s GlitchRealm project](https://app.netlify.com/projects/glitchrealm) confirm **Project configuration → Environment variables** has `GLITCHREALM_GA4_ENABLED=true` restricted to **Builds** in **Production** only. Do not set it globally or in previews.
3. After those checks, the release owner can review a change setting `"approved": true`. Both gates, the exact HTTPS production origin and saved visitor opt-in are required. Use the approved deploy workflow; do not manually deploy as part of a documentation handoff. Check eligible pages and nonproduction builds in isolation first, then verify receipt using passive GA4 reports after release.
4. To pause collection in a subsequent build, return the checked-in gate to `false` or disable the scoped Netlify flag, then use the approved release process. Do not roll back to an old deployment with the prior tag bootstrap without reviewing its collection behavior. This does not delete data already in GA4.

### Game and discovery events

For game-specific events, include `game_id` (stable public catalog ID; use a nonnumeric prefixed ID where needed) and, where known, the authoritative primary `game_category` and `game_hosting_type` (`first_party`, `third_party`). Send `game_player_type` (`embedded`, `external`) for a known player mode. Omit inapplicable parameters rather than guessing. Use `launch_source` from a bounded internal enum: `home_recommendation`, `featured`, `library`, `category`, `search`, `related`, `direct_game_page`, `external_referral`. The last two describe entry to the game page, not GA4's session acquisition attribution. Carry only the immediate discovery context to the selected title and reset it when no longer applicable.

| Event | Trigger and extra parameters |
| --- | --- |
| `game_view` | Once per actual canonical game detail view, not every hydration, widget render, or redirect. |
| `game_launch` | One deliberate attempt after notices are accepted, whether opening an embed or choosing external play. Retries from an explicit new action can count as new attempts; internal retries do not. |
| `game_player_open` | The embedded frame is inserted into the visible player. Not proof that the game loaded or was played. Automatic opens do not count as deliberate launches. |
| `game_player_exit` | Once per continuously consented player instance when it closes, is replaced, or the user leaves. Record numeric `player_duration_seconds` with a monotonic clock, excluding back/forward-cache suspension. Discard durations when consent was absent at open or withdrawn before exit. Best-effort on page departure; no heartbeat. |
| `game_play_qualified` | Once per attempt after an integrated game reliably verifies at least 30 cumulative seconds of active gameplay. Treat the threshold as a product definition and reapprove changes to it. No signal from a click, iframe load, timers in a parent page, or focus alone. |
| `game_fullscreen` | On actual fullscreen entry for that player, not the button click, failed request, or fullscreen exit. |
| `game_external_visit` | When a real user action opens/navigates toward the external game URL, after notices. Label this **external game opens**, not confirmed visits to another origin. Do not send the full URL. This can coexist with `game_launch` but it is a subset, not a separate launch to add. |
| `game_load_error` | Once per attempt for a terminal failure detected by the player, after internal retries. `error_type`: `timeout`, `blocked`, `unavailable`, `other`. Don't report a cross-origin timeout as definitive evidence of what happened inside the game. |
| `game_share` | After a successful native share or copy-link action; a click, denial or cancellation is not a share. Reuse GA4's `share` instead only if adopting it consistently, not both. |
| `game_search` | Once per committed gaming search, not per keystroke. Send an optional `search_term` only when the value resolves to a known public catalog title or approved controlled taxonomy term; omit raw text. Suppress the duplicate automatic search event for this action where applicable, and strip user input from GA-bound URLs. |
| `game_category_select` | After a user selects a category, with normalized `category_name` and the same value as registered `game_category`. No game ID for category-only actions. |
| `game_featured_click` | On intentional selection of a game from a featured module, with `game_id` and `launch_source=featured`; don't count impressions or infer a launch. |

Qualified play is still deferred: this player does not receive a trusted gameplay signal. Use an allowlisted, versioned integration when a game can supply one. If using messages between a game and its parent, validate the expected origin, window source, active attempt and schema; do not weaken the iframe sandbox or read inaccessible frame content. Keep attempt identifiers in local state for de-duplication, not as GA parameters. Display player-open duration separately from actual gameplay. Do not infer watch time or gameplay time for unsupported games.

### Giveaways and content events

| Event | Trigger and parameters |
| --- | --- |
| `giveaway_view` | Once per published giveaway detail view; stable public `giveaway_id` (routing slug). |
| `giveaway_entry_start` | Once when the visitor intentionally starts the entry form, not on modal mount or field edits. `giveaway_id`; optional `entry_source` from `home`, `directory`, `detail`, `promotion`. |
| `giveaway_verification_requested` | Only after the existing operation accepts the verification request. Deduplicate repeated handler callbacks; do not record failed requests as successes. `giveaway_id`. |
| `giveaway_entry_confirmed` | Only after the existing verification request reports a **newly persisted** entry (successful response with `alreadyEntered === false`). Never fire on a replay, cached screen, reload, rejection, or delivery of a verification code. `giveaway_id` only. |
| `giveaway_share` | Only on a successful share or copy-link action. `giveaway_id` only. |
| `page_view` | Existing page view for an article, review, or announcement, enriched where applicable with `content_type` (`article`, `review`, `announcement`). Reuse the standard page/path dimensions. |
| `select_content` | Intentional click on a featured article or promotional banner for which placement reporting is needed. Use `content_type` and an approved public `item_id` if needed; do not count the same click twice in a funnel if Enhanced Measurement also observes an outbound click. |
| `newsletter_subscription_confirmed` | Only when a new subscription is confirmed by the existing subscription flow. Do not treat a submit click or pending double opt-in as confirmed, and never include the subscriber address. |
| `share` | Successful editorial share or copy action; include `content_type`, and `item_id` only when it is a public content ID. |

Reserve the key-event slots for `game_play_qualified` and `giveaway_entry_confirmed` after successful end-to-end verification. Proposed count method: **once per event**, with deduplication at the source and no default monetary value. Leave `purchase` unchanged and do not use it for giveaways. GA4 definitions don't create events, and changes do not retroactively reconstruct earlier activity.

Editorial article/review views and existing featured/promo clicks are covered. No editorial share action or confirmed-newsletter frontend signal was found in the active main-site flow, so those hooks were not added. Announcement page views use the standard page view; add a distinct `content_type` only when there is a dedicated announcement route. Game search records the committed action without the term, including when a query would happen to match a title.

### Definitions and consent

| Registered event dimension | GA4 display label |
| --- | --- |
| `game_id` | Game ID |
| `game_category` | Game category |
| `game_hosting_type` | Game hosting type |
| `game_player_type` | Game player type |
| `launch_source` | Launch source |
| `giveaway_id` | Giveaway ID |
| `error_type` | Game load error type |
| `content_type` | Content type |

Resolve titles from the public catalog in reporting; don't register `game_title` or `giveaway_title`. Do not register `search_term`, `category_name`, `entry_source`, session/attempt IDs, or raw links as extra dimensions in Phase 1. **Player Open Duration** is already registered. To inspect it, go to **Admin → Data display → Custom definitions → Custom metrics**: event parameter `player_duration_seconds`, scope **Event**, unit **Time → Seconds**. Do not create it again. MCP metadata exposes `customEvent:player_duration_seconds` (sum), `averageCustomEvent:player_duration_seconds`, and `countCustomEvent:player_duration_seconds`. Filter reports to `eventName=game_player_exit`; the average is per recorded exit, not per launch or verified play session. Metadata visibility verifies registration, not receipt of live values. No custom metric is required for standard GA4 engagement. See [Google's metric setup](https://support.google.com/analytics/answer/14239619).

- Default allowlist: exact hostname `glitchrealm.ca` on HTTPS. Do not allow subdomains by suffix. Exclude localhost, all previews, staging, auth/admin routes and internal/automated testing **before** loading the analytics tag or issuing requests. Coordinate both app gating and GTM triggers so alternative tags do not bypass it.
- To opt out on a testing browser, set `localStorage.setItem('gr_analytics_opt_out', '1')` on the application origin before navigation to a tracked page. To resume, remove that key and navigate again. Automation must set `window.GLITCHREALM_ANALYTICS_DISABLED = true` with its pre-document initialization hook. Both gates prevent initial Google Analytics requests. An external browser/network block remains an option; debug mode alone is not an opt-out. IP rules do not cover remote workers or cloud tools.
- Main-site GA4 is **opt-in**, separate from advertising and essential cookies. The tag does not download before a saved explicit Analytics choice; old essential-analytics preferences are not consent. The footer’s **Manage Consent** panel can withdraw consent, including across tabs. Withdrawal disables further measurement; it does not erase previously collected data. Sanitize page URLs, referrers, titles, link parameters and promoted fields; never send query strings with personal data, email or hashed email, names entered by users, auth tokens, verification codes, raw search text, form fields, or raw errors. Do not attach customer IDs to anonymous giveaway events.
- Use only standard Google collection. No event collector, event database, per-event Netlify function or Firebase/Neon/Netlify DB writes, heartbeat, polling, or synthetic production traffic. Use bounded local state, emit at transitions, and don't block navigation, gameplay, or giveaway verification on Analytics. Fail silently without retry loops.

### Validation before activation

Use unit-level mocks for host/consent/opt-out gates, event shape, lifecycle and deduplication; use controlled tagging diagnostics rather than repeatedly loading production. Verify that previews emit nothing to this destination, and that page views and each approved gaming or giveaway action reach the correct measurement ID once. Cover a notice cancellation, externally opened game, iframe load without a game signal, timeout/retry, actual fullscreen entry, and successful versus duplicate giveaway confirmation. Inspect outgoing payloads for unintended form/URL information. Use read-only GA4 reports to check observed production hostname and event names from genuine traffic. Verify both IP matches separately and get explicit approval before permanent filtering. Exclusions do not prevent Netlify from charging for ordinary website requests.

The final Phase 3 review passed the full local production-context build, Netlify's function-runtime check, the repository's [offline tag tests](../../scripts/checks/test-analytics.mjs), and Chromium validation with all browser requests intercepted. The browser exercised consent, tester/preview exclusion, player reload and back/forward-cache lifecycle, rejection of durations that included a non-consented frame, and both new and duplicate giveaway entries without reaching Google or the production website. Deploy Preview and Preview Server builds contained no GA4 bootstrap even when the flag was deliberately set. Real Google delivery and the Active IP filter's effectiveness are not verifiable from mocked browser results; use passive observations from ordinary traffic after an approved rollout.

## Admin Portal AI: future reporting contract

Do not implement until instructed. Use the existing portal's authenticated server/reporting interface, not a new analytics collector. Authorize portal roles on the server, pin the property and hosts in server configuration, and use separate, least-privilege, property-only read credentials for the Google Analytics Data API. Prefer short-lived credentials via an approved workload identity; keep secrets and API authorization off the browser and out of source control. Do not expose OAuth state, IP rules, property administration or raw GA API credentials. Show filter status only when verified.

| View | Data API report shape and interpretation |
| --- | --- |
| Overview and historical reports | `runReport` with the selected date range; separate aggregate and trend queries. Standard metrics include `totalUsers`, `activeUsers`, `newUsers`, `screenPageViews`, `sessions`, `engagedSessions`, and `engagementRate`. For average engagement per session use supported engagement duration divided by compatible session count; label the denominator. Use grouped dates for daily, weekly, monthly, quarterly, annual and custom reports, and compare aligned periods. |
| Games and giveaways | Filter `eventName` to the allowed event family; use `eventCount` with `customEvent:game_id`, `customEvent:launch_source`, `customEvent:game_category` or `customEvent:giveaway_id` only once metadata confirms compatibility. Query `customEvent:player_duration_seconds` only after metric registration. Compute a launch funnel from distinct users/sessions or a supported funnel report; label simple count ratios as counts, not user conversion. External opens and qualified play are separate KPIs. |
| Audience and acquisition | Split reports by compatible dimensions: `country`, `region`, `deviceCategory`, `operatingSystem`, `browser`, `screenResolution`, `newVsReturning`, `sessionDefaultChannelGroup`, `sessionSourceMedium`, `sessionCampaignName`, and `landingPage`. Derive organic, direct, referral, social and campaign views from GA4 attribution rather than new events. Don't add distinct-user totals across rows or dates. |
| Engagement and content | Use safe path-based dimensions without query strings, supported engagement metrics and content/event filters. Report exit pages only where GA4 can support the calculation; don't infer exits from the least-viewed or last rows. Do not expose raw search text. |
| Realtime | On explicit refresh, use `runRealtimeReport` with supported dimensions and metrics only. Show current users and recent events; include geography or page/game breakdowns only if that API can support them and honor production-scope reporting. If the required hostname filter isn't supported by Realtime, label the data as stream/property-wide or omit it when production-only is required. |

Default core reports to exact `hostName = glitchrealm.ca` for historical preview separation; use the same filter for export and comparisons, subject to Data API compatibility. Don't silently fall back to mixed-host metrics. Cache server-side with an allowlisted report ID, normalized dates, property and filters in the key. Coalesce identical in-flight requests; as initial defaults cache closed-period reports for 1 hour and current-period reports for 10 minutes. Realtime is manual only, with a minimum 60-second refresh interval. Use per-user and property-level refresh limits, capped retries with jitter for transient errors, and serve a labeled last-good cached result during outages. No scheduled background synchronization or dedicated analytics database.

Bound pages and date ranges and use batched Core reports where compatible. Render analytics freshness in the property timezone, API status, cached/live state, schema availability and quota where the API returns it. CSV/JSON exports should reuse authenticated, filtered cached results with applied filters, dates and data freshness included. Treat missing, thresholded, incompatible or stale values distinctly from a verified zero; show percentage change as unavailable when the comparison baseline is zero. Avoid exports or reports that expose unnecessary high-cardinality fields.

## Legal Center AI and maintenance

Before enabling collection, give the Legal Center owner these updates:

- [Cookie Policy](../../sites/legal/documents/cookie-policy.html): update the main-site **Analytics (essential)** label to **Analytics (optional)**. Describe the separate, off-by-default Google Analytics choice and withdrawal via **Manage Consent**. Remove or narrow references to Firebase Analytics collecting main-site events. Don't describe player-open duration as gameplay, or imply ads personalization is part of Analytics consent.
- [Privacy Policy](../../sites/legal/documents/privacy-policy.html): name GA4 and its provider/purpose, describe page, acquisition/device, game player, and giveaway outcome events and the safeguards around identifiers, and distinguish operational giveaway data from GA4 events. Confirm retention wording: Phase 3 verified this property's **event data retention is two months**, with user-data retention reset on new activity enabled. This is not a blanket retention limit for aggregate reports or for cookies. Review recipient/transfer disclosures and rights wording with the policy owner.
- Review other hosts' separate practices before changing claims about them. Do not imply the main-site changes removed Analytics from the independently managed Legal Center or Admin Portal. Keep the Legal Center hardcoded; no policy edits or retention/permission changes were made in Phase 3.

For each future event, document the trigger, deduplication key (local only), allowable parameters, consent and failure behavior, supported reports, and if/how it becomes a key event. Monitor unexpected hostnames, missing definitions, quota usage and product-vs-Netlify costs without production crawling. Keep credentials separate, current and out of source control. Update individual IP matches in GA4, recheck Testing on genuine activity when needed, and require explicit approval before enabling any permanent filter, changing retention/access, or destructive operations.
