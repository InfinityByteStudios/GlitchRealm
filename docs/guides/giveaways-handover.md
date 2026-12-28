# GlitchRealm Giveaways — Admin Console handover

Giveaways live on the existing Netlify main site and use the default Firestore database in **shared-sign-in**. Resend is the only email transport. There is no participant authentication, Neon dependency, admin UI, or new site. The site and giveaway rules were deployed on December 27, 2026. No giveaway content was published.

## Firestore contract

### `giveaway_admin/{authoringId}` — private authoring record

Use the public fields below in the authoring record. Drafts may be incomplete; all required fields must be valid before publication. The server allocates the optional `slug` (string, stable after first publication). An authoring ID is a string of 1–100 letters, digits, underscores or hyphens; a Firestore auto ID is fine.

Store confidential fields only on the private record or in a private subcollection. For future Admin Console work, recommended private fields are `createdAt`, `updatedAt` (timestamps), `createdBy`, `updatedBy` (Firebase UIDs), and `internalNotes` (string), all optional. For individually delivered prizes, the proposed server-only path is `giveaway_admin/{authoringId}/prizes/{prizeId}` with `secret` (string), optional `assignedEntryId` (string), and optional `deliveredAt` (timestamp). This feature does not create, assign or deliver prize records. Do not store private artifacts in public storage.

### `giveaways/{slug}` — public projection

The document ID is the URL slug: lowercase ASCII words separated by hyphens, at most 96 characters. The canonical location is `https://glitchrealm.ca/giveaways/{slug}`. No separate slug field is required on this document.

| Field | Firestore type | Required / meaning |
| --- | --- | --- |
| `status` | string | Required. Lowercase status from the table below. A draft tombstone contains **only** this field. |
| `title` | string | Required for publication; 1–120 characters. |
| `description` | string | Required; full plain-text description, max 8,000. Used to derive search/social summaries. |
| `coverUrl` | string | Required; public HTTPS artwork URL (or a main-site root-relative path). Use an image suitable for wide cards/link previews. |
| `coverAlt` | string | Required; meaningful artwork description, max 240. |
| `prizeName` | string | Required; short prize name, max 180. |
| `prizeDetails` | string | Required; public-only prize details, max 8,000. Never include codes or claim credentials. |
| `retailValue` | number | Required; nonnegative amount in major currency units, e.g. 49.99. |
| `currency` | string | Required; uppercase ISO 4217 code, e.g. CAD. |
| `providerName` | string | Required; public provider name, max 120. |
| `providerUrl` | string | Required; absolute HTTPS provider link. |
| `winnerCount` | integer | Required; positive number of winners. |
| `opensAt`, `closesAt` | timestamp | Required; opening is inclusive, closing is exclusive and strictly later than opening. Store instants; the site displays the viewer’s local time. |
| `eligibility` | string | Required; approved plain text, max 8,000. |
| `rules` | string | Required; approved plain text, max 20,000. |
| `rulesVersion` | string | Required; 1–100 characters. Change it when rules or eligibility change and retain the versioned source text privately for auditing consent. |
| `winnerLabels` | array of strings | Optional; only on completed or archived records. No more than `winnerCount` items; each is 1–80 characters. Supply only approved public display labels (e.g. a consented alias), never copy a participant record or reveal contact details. |
| `cancellationNotice` | string | Optional; for cancelled records, max 1,500. The site also shows a default cancellation notice. |

Giveaway text is rendered as text, not HTML. Images are external links, not fetched by the application server. Keep artwork and provider URLs public and free of access tokens or personal data.

| Stored status | Public behavior |
| --- | --- |
| `draft` | Hidden. Direct URL returns 404. A previously published slug is reserved, not deleted. |
| `scheduled` | Public; upcoming before opening, active during the date window, closed after closing. |
| `active` | Public; also bounds entry by dates (upcoming before opening and closed after closing). |
| `closed` | Public/past. Does not accept entries regardless of dates. |
| `drawing` | Public/past. Displays that winner selection is in progress. |
| `completed` | Public/past. Displays approved winner labels when supplied. |
| `cancelled` | Public/past. Shows a cancellation notice and disables entries. |
| `archived` | Excluded from directory/home. The historical URL and approved winner labels remain readable. |

Scheduled/active transitions are derived wherever displayed and during both entry transactions; Firestore is not rewritten by a timer. Live listeners reflect Firestore updates without a site deploy. The Edge function provides current crawler/social metadata without long-lived caching. Social networks may retain their own link-preview cache after a change.

### Private operational records

The `entryId` is the hex HMAC-SHA-256 of a typed identifier containing slug and normalized email. It couples the challenge and verified entry at deterministic document paths without using an email address as the Firestore ID. Keep the HMAC secret stable to preserve deduplication.

| Document path | Stored fields |
| --- | --- |
| `giveaway_private/{slug}` | `authoringId` (required string for a reservation; managed by the publication helper). |
| `giveaway_challenges/{entryId}` | While pending: `id` (UUID string), `codeHash` (hex HMAC string), `attempts` (integer), `displayName` (string), `country` (ISO 3166-1 alpha-2 string), `rulesVersion` (string), `sentAt`, `expiresAt` (timestamps). After successful verification, only `id`, `sentAt`, and `expiresAt` remain until cleanup. |
| `giveaway_private/{slug}/giveaway_entries/{entryId}` | `displayName` and normalized `email` (strings), `country` (ISO alpha-2 string), `rulesVersion` (string), `acceptedAt` and `verifiedAt` (timestamps). All required. This document exists only after successful email verification. |
| `giveaway_rate_limits/{bucketId}` | `count` (integer), `resetAt` (timestamp). Both required. Rate-limit bucket IDs are keyed digests of action and scope; no raw IP addresses or email addresses. App Check replay records use an `appcheck_` prefix and SHA-256 digest of the signed token; the token is not stored. |
| `giveaway_confirmation_outbox/{jobId}` | `to` (normalized email), `slug`, `title`, `prize`, `provider` (strings); `closesAt`, `nextAt`, `purgeAt` (timestamps), `attempts` (integer); optional `lease` (UUID string or null). Job ID is `{slug}_{entryId}`. A completed delivery removes the job. |

The existing Netlify schedule removes expired challenge, rate-limit and mail records every five minutes in bounded batches. It does not rely on billed Firestore TTL; expiry is enforced independently by the entry transactions. Entries themselves have **no automatic retention policy**; set a participant-data retention and deletion process before launch, including treatment of any private exports, provider logs and backups. Deleting a verified entry during an open giveaway permits re-entry for that email unless the future Admin Console intentionally preserves a private deduplication marker.

### Security rules and indexes

The deployed [Firestore rules](../../backend/firebase/rules/firestore.rules) grant only these client reads:

- Get a public document by slug when status is `scheduled`, `active`, `closed`, `drawing`, `completed`, `cancelled`, or `archived`.
- List only with a query constrained to a subset of those statuses **excluding** `archived`. The directory queries `status in` all six directory statuses; homepage queries `status in ['scheduled', 'active']`. Unfiltered lists are denied.
- Deny all client writes to giveaways and deny all client access to each giveaway private path, including Firebase clients with the existing admin claim. Trusted server code uses IAM through the Admin SDK.

No new index configuration is required. Keep automatic single-field collection indexes on `giveaways.status`, `giveaway_challenges.expiresAt`, `giveaway_rate_limits.resetAt`, and `giveaway_confirmation_outbox.nextAt` and `purgeAt`. Existing Firestore indexes are unchanged.

## Publication and Admin Console

1. Author within `giveaway_admin/{authoringId}`. When publishing, the Admin Console's server must verify the existing Firebase ID token and administrator role before invoking [publishGiveaway](../../netlify/functions/lib/giveaway-publication.mjs). Do not expose the helper directly to the internet or ship service-account credentials to a browser.
2. Call `publishGiveaway(db, authoringId)` with the Admin SDK on the existing database. It generates and reserves a collision-safe slug, validates and allowlists public fields, and writes the projection in a transaction. It returns `{ slug, url }`; an unpublished draft with no slug returns `null`. This same helper can be called from a trusted operator script until the Admin Console UI exists.
3. On edits, perform the same projection step. Reuse the reserved slug, even if the title changes. Never assign or edit the private `slug` manually. Setting the authoring status to `draft` and projecting removes all public fields and hides the URL; archive instead to retain visibility. A trusted operator can change a published Firestore projection's status directly for an immediate update, but must keep the source authoring record in sync. Writing only the private authoring record does not publish it.
4. For notification banners, use the existing `site_banners` workflow and set `linkUrl` to the returned URL (or `/giveaways/{slug}`), with `linkText` such as “View giveaway.” The banner system already accepts internal routes. Set `expiresAt` and deactivate stale announcements as appropriate.
5. The future Admin Console should separately authorize participant access, winner selection, announcements and prize delivery, with audit logs and no bulk participant data sent to the public site. Selecting winners, approving labels and delivery are not automated by this feature.

## Verification and email

1. The browser collects display name, email, ISO country, eligibility and rules acceptance. It obtains a **limited-use Firebase App Check** token and posts to the existing main site's Netlify runtime. No login is needed. The server requires the same origin, Netlify's trusted client IP, an unused App Check token for the main site app, and a currently open campaign with the submitted rules version.
2. Firestore atomically reserves the send and enforces a 60-second same-giveaway/email cooldown, 4 sends per recipient per one-hour bucket across campaigns, 20 sends per IP per hour, and a global budget of 240 sends per hour. Each code is six digits (including leading zeroes), cryptographically random, valid for 10 minutes, and stored only as a keyed digest bound to the giveaway, email and random challenge ID. Resending replaces the challenge. The old numeric code is not reused when its digest is still available.
3. The second request obtains a new limited-use App Check token. The server rechecks opening/closing, publication and rules version, limits guesses to five per challenge and verification requests to 60 per IP/hour, and compares the digest in constant time. It consumes the challenge, creates one entry, and queues the confirmation in a single Firestore transaction. Concurrent verification cannot create two entries. A returning participant can prove control again and see “already entered” without a second entry or confirmation.
4. The system sends confirmation immediately when possible. If unavailable, a Netlify scheduled function retries due messages every five minutes with leases and a consistent Resend idempotency key. Jobs are retried for at most 23 hours; late or persistently failed sends are not guaranteed. The verified entry remains valid even when email delivery fails. Monitor generic function log stages and the Resend dashboard for delivery failures. Neither action adds a marketing contact or subscription.
5. Both HTML/text templates are in [giveaway-email.mjs](../../netlify/functions/lib/giveaway-email.mjs) and use the existing [GlitchRealm logo](../../assets/favicon-192.png). They reuse the existing Resend transport in [game-manage-email.js](../../netlify/functions/lib/game-manage-email.js) with the explicit **GlitchRealm Giveaways &lt;giveaways@glitchrealm.ca&gt;** sender. Game-management email defaults are unchanged. The footer links to the Legal Center and existing general Privacy Policy; add specific legal links only when approved URLs are supplied. No giveaway legal documents are created by this implementation.

## Runtime configuration and rollout

| Setting | Scope |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Existing server-side Netlify configuration; must be `shared-sign-in` (the existing default). |
| `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Existing Netlify Functions-scoped credentials for the Admin SDK. Never use in a frontend build. |
| `RESEND_API_KEY` | Existing Functions-scoped secret. Must have permission to send on verified `glitchrealm.ca`. |
| `GIVEAWAY_HMAC_KEY` | New Functions-scoped secret: 32 securely random bytes encoded as 64 hex characters (e.g. generated with `openssl rand -hex 32`). Keep consistent across runtimes; plan a private migration of existing IDs before rotation. |
| `GIVEAWAY_APPCHECK_SITE_KEY` | Public reCAPTCHA Enterprise **site** key already associated with the existing main web app `1:332039027753:web:aa7c6877d543bb90363038` in Firebase App Check. Set in Netlify Functions; its value is intentionally returned by the config GET. |

- Reuse the **existing web app's** reCAPTCHA Enterprise registration for the main site hostname(s). This feature validates the signed JWT with Firebase's published keys and consumes each accepted token atomically in its private Firestore rate-limit collection. It needs no separate App Check IAM permission or project-wide enforcement. The existing public Edge reads use Firestore security rules anonymously.
- The existing game-management sender already targets `no-reply@glitchrealm.ca`. The existing runtime credential sent both templates as `giveaways@glitchrealm.ca` to [Resend's delivery test sink](https://resend.com/docs/dashboard/emails/send-test-emails) and to the authorized GlitchRealm operator inbox. Both actual test emails appeared in the Gmail inbox. No public test giveaway was published. If replies should be received, route that address separately using the existing mail setup.
- Deploy the Firestore rules to the existing project with `firebase deploy --only firestore:rules --project shared-sign-in` (review and preserve any remote rule updates first). The initial production release overlaid only the Giveaways blocks onto the deployed rules to avoid changing unrelated permissions. Deploy the main site through its existing Netlify pipeline. No Firebase Cloud Functions or Firebase Hosting deployment is needed. The confirmation and cleanup schedule runs on published Netlify deploys.
- Verify the public directory and current previews, then complete a launch smoke test with approved test content in an authorized environment and a controlled recipient. Verify App Check, code and confirmation delivery from the specified sender, expiry/resend, and privacy from a signed-out browser. Publish real content only after approved rules, eligibility and artwork are ready.

### Tests

From the repository root, install dependencies with `npm ci` and `npm ci --prefix backend/firebase/rules/tests`. Run `npm test --prefix backend/firebase/rules/tests` with Java installed. The workflow tests use a demo Firestore emulator, real Firestore transactions/rules, an attestation stub and a captured mail transport. They do not write live data or send real email. A local Chrome smoke test covered the directory, detail layout, entry/verification UI and homepage visibility with a Firestore emulator and captured email. Run `npm run build` and `node scripts/checks/check-function-runtime.mjs` for main-site and Netlify build checks.

Release verification passed 55 tests and checked that the live directory loads, an unpublished URL returns 404, and an entry request without App Check proof is rejected. A temporary Firebase test attestation reached the production giveaway gate and was rejected on replay; the test credential was revoked. The regular reCAPTCHA provider remains required for participants. Both real sender emails reached the operator inbox in a delivery-only test. An accepted entry against a live campaign was not tested because there was no approved giveaway to publish.

## Files created or modified

| Area | Files |
| --- | --- |
| Main site | [directory](../../sites/main/pages/giveaways/giveaways.html), [detail](../../sites/main/pages/giveaways/giveaway.html), [CSS](../../css/giveaways.css), [catalog/detail client](../../js/giveaways.js), [entry form](../../js/giveaway-form.js), [shared status/URL model](../../js/giveaway-model.mjs), [homepage](../../index.html), [header](../../components/header.html), [footer](../../components/footer.html) |
| Routing/SEO | [redirects](../../_redirects), [Netlify config](../../netlify.toml), [metadata registry](../../scripts/lib/site.mjs), [sitemap](../../sitemap.xml), [giveaway Edge renderer](../../netlify/edge-functions/giveaway-detail.ts) |
| Server | [entry function](../../netlify/functions/giveaway-entry.mjs), [App Check verifier](../../netlify/functions/lib/giveaway-app-check.mjs), [giveaway Firestore import](../../netlify/functions/lib/giveaway-firestore.mjs), [scheduled confirmation and cleanup](../../netlify/functions/giveaway-confirmations.mjs), [entry transactions and outbox](../../netlify/functions/lib/giveaway-entry.mjs), [publication helper](../../netlify/functions/lib/giveaway-publication.mjs), [templates](../../netlify/functions/lib/giveaway-email.mjs), [shared Resend transport](../../netlify/functions/lib/game-manage-email.js), [shared Firebase initialization](../../netlify/functions/lib/game-manage-firebase.js), [dependencies](../../package.json), [lockfile](../../package-lock.json) |
| Firebase/test | [security rules](../../backend/firebase/rules/firestore.rules), [test runner](../../backend/firebase/rules/tests/package.json), [emulator tests](../../backend/firebase/rules/tests/giveaways.test.mjs) |
