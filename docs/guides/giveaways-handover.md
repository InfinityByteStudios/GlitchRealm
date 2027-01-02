# GlitchRealm Giveaways — Admin Console handover

Giveaways live on the existing Netlify main site and use the default Firestore database in **shared-sign-in**. Resend is the only email transport. There is no participant account requirement, Neon dependency, or new site. The correct Admin Portal is maintained separately. This Main Site change provides its authenticated integration API; the legacy portal in this repository is intentionally unchanged. Administrative requests require the existing Firebase admin/developer custom claims. The site and giveaway rules were deployed on December 27, 2026. No giveaway content was published.

## Firestore contract

### `giveaway_admin/{authoringId}` — private authoring record

Use the public fields below in the authoring record. Drafts may be incomplete; all required fields must be valid before publication. The server allocates the optional `slug` (string, stable after first publication). An authoring ID is a string of 1–100 letters, digits, underscores or hyphens; a Firestore auto ID is fine.

Store confidential fields only on the private record or in a private subcollection. For future Admin Console work, recommended private fields are `createdAt`, `updatedAt` (timestamps), `createdBy`, `updatedBy` (Firebase UIDs), and `internalNotes` (string), all optional. The separately maintained Admin Portal now stores the actual prize inventory at `giveaway_admin/{authoringId}/prizes/{prizeId}` with AES-256-GCM-encrypted details and reserves each winner’s prize at `giveaway_private/{slug}/winner_prizes/{entryId}`. The claim integration described below reads these existing records; it does not create a second vault. The older optional manually entered delivery text remains supported only when no vault prize is assigned. Do not store private artifacts in public storage.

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
| `giveaway_confirmation_outbox/{jobId}` | `to` (normalized email), `slug`, `title`, `prize`, `provider` (strings); `closesAt`, `nextAt`, `purgeAt` (timestamps), `attempts` (integer); optional `lease` (UUID string or null). Job ID is `{slug}_{entryId}`. Provider acceptance removes the job, but a separate email record is retained. See the claim extension below for additional job kinds and fields. |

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
5. The future Admin Console should separately authorize participant access, winner selection, announcements and prize delivery, with audit logs and no bulk participant data sent to the public site. Winner selection and public announcement approval remain manual administrative decisions. The backend now supports private winner invitations, claim-page authoring and fulfilment tracking for integration into the separately maintained Admin Portal; see below.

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


## Account-free prize claims and operational records (December 31, 2026)

This extends, rather than replaces, the entry verification and confirmation implementation. No new Firebase project, email service, account requirement or GA4 change is required. The later Admin Portal vault integration needs the existing vault key provisioned separately to the Main Site’s Functions environment, as documented below. Production deployment status is recorded below. The existing checked-in Analytics release gate remains unchanged. Apply the updated Firebase rules and release through the existing approved pipeline separately; do not manually start deployment or enable Analytics under this handover.

### Intended Admin Portal workflow (separate portal integration)

Implement **Giveaway claims** in the correct, separately maintained Admin Portal using the API contract below. Do not add controls to the legacy portal in this Main Site repository. The intended workflow is to supply a published giveaway slug, then:

1. Edit and preview its heading, introduction, claim instructions and confirmation message. Save them before sending invitations. This is plain-text claim-page authoring, not a public giveaway editor. The existing publication contract still governs giveaway authoring. Claim copy is shared by winners of that giveaway, read at request time, and never projected onto public giveaway documents. Do not put secrets or participant information in shared claim copy.
2. Review verified entries (50 per page; Next entries advances by document ID). Select **Prepare invitation**, choose a deadline within 30 days, and optionally supply unique private prize delivery text. Administrators are responsible for choosing winners according to the official rules and assigning the correct unique prize; there is no random draw or inventory allocator.
3. **Send winner invitation** reserves a winner place and queues a branded private-link email to the entry's already-verified email. No arbitrary recipient field is accepted. Selection is permitted only after entries close, for closed/drawing/completed/archived campaigns. The server enforces winnerCount and prevents concurrent invitations for one entrant or over-allocation of winner places.
4. Review the entry's claim status, deadline, **Claimed** timestamp, delivery status and manual delivery timestamp. Refresh the section for current activity; this view is not a live listener. Email acceptance timestamps are distinct from manual delivery timestamps.
5. Unclaimed/expired invitations can be revoked. This invalidates the old link, releases the winner place and permits a new invitation with a fresh link/deadline. Revocation cannot undo a successful claim. Old claim audit records are retained.
6. With private delivery text, claiming automatically queues an email with that text/code. Without it, the prize is manual fulfilment: give the winner appropriate instructions in the claim-page copy, and use **Mark manual prize delivered** after fulfilment. No shipping address or other personal information is collected by this implementation.

The API returns up to 100 matching email records ordered by document ID, not by time; the portal must label that limit. Complete history stays in Firebase for future filtering, pagination, exports and delivery-webhook integration.

### Winner experience and security

The canonical page is `/claim-prize`. Invitation links use `/claim-prize#<token>`, where the token is 32 cryptographically random bytes encoded as 43 base64url characters. The page immediately removes the fragment from the address bar/history before loading external SDKs. Tokens are sent only in JSON request bodies; they are never placed in query strings, operational counters, email-history records, GA4 events or API responses. The page is noindex/nofollow/noarchive, uses no-referrer, has no advertising or Analytics loader, and loads only App Check rather than account/profile services.

The claim document ID is the SHA-256 digest of the random token; the claim document never stores the raw token. Only the server-only invitation outbox temporarily contains the raw token until provider acceptance or expiry. The invitation link alone is not authorization: private inspection and claim actions additionally require a one-time code sent to the winner’s verified entry email, followed by a short-lived access proof. Keep both the link and code private. A lost/compromised link can be revoked and reissued before claiming; after claiming there is no self-service change of recipient or second delivery.

Both inspection and claim actions require same-origin JSON, the trusted Netlify client IP, a fresh limited-use Firebase App Check token and the existing runtime configuration. All claim requests, including unknown/malformed capabilities, share a hashed per-IP rate limit of 60/hour. Claims recheck campaign status, the entry-to-claim binding, revocation and deadline server-side. Merely opening/inspecting the link cannot claim a prize. Explicit confirmation atomically marks claim and entry, increments the prize-claim counter and creates a deterministic delivery job. Concurrent/repeated confirmation returns an already-claimed result without another prize email. Confirmed claims remain inspectable after fresh email verification after the deadline unless revoked/campaign unavailable; cancelled/draft campaigns disable claims. Claim URLs are never exposed on public giveaway pages.

### Additional Firebase schema

All new paths deny **all Firebase client reads and writes**, including clients with admin custom claims. The existing trusted Admin SDK handles them through authenticated backend actions. Timestamps below are Firestore timestamps, not ISO strings (API serialization returns ISO strings).

| Path | Fields and semantics |
| --- | --- |
| `giveaway_private/{slug}` (additional fields) | `claimPage` map: `heading` (1–120 chars), `introduction` (1–2,000), `instructions` (1–4,000), `successMessage` (1–2,000); `claimPageUpdatedAt` timestamp, `claimPageUpdatedBy` Firebase UID. Defaults are provided when not yet authored. `selectedWinnerCount` integer includes invited and claimed places; revocation of an unclaimed invitation decrements it. The existing `authoringId` is preserved by merge writes. |
| `giveaway_private/{slug}/operations/totals` | Integer counters `verificationRequests`, `successfulVerifications`, `completedEntries`, `failedAttempts`, `duplicateAttempts`, `prizeClaims`; `updatedAt` timestamp. Missing counters mean zero. Contains no email, token, code, participant name or IP. |
| `giveaway_operational_totals/all` | Same counters across campaigns, including failed requests with unknown/malformed claim tokens that cannot safely be attributed to a campaign. Fixed document ID; not arbitrary client-created counter paths. |
| `giveaway_private/{slug}/giveaway_entries/{entryId}` (additional fields) | `claimId` token-digest ID; `selectedAt`, `claimExpiresAt` timestamps; `claimStatus` = `invited`, `claimed` or `revoked`; `claimedAt` timestamp on success. For claimed prizes: `deliveryStatus` = `queued`, `accepted`, `expired`, `manual_pending` or `manual_delivered`. Email provider acceptance adds `deliveryAcceptedAt`; manual completion adds `deliveredAt` and `deliveredBy` UID. Revocation removes claimId/claimExpiresAt, keeps selection history on the claim record, and allows reinvitation. Expired invitation status is derived from claimExpiresAt, not rewritten by a timer. |
| `giveaway_claims/{tokenDigest}` | `slug`, `entryId`, verified `email`, snapshotted `title`/`prize`; `status` = `invited`, `claimed` or `revoked`; `createdAt`, `expiresAt`, `selectedBy` UID; `deliveryMode` = `email` or `manual`; optional private `secret` delivery text (1–8,000 chars). Successful claims add `claimedAt`; revocation adds `revokedAt` and `revokedBy`; manual delivery adds `deliveredAt` and `deliveredBy`. No raw token. |
| `giveaway_email_records/{messageId}` | `slug`, `to` verified email, `kind` = `verification`, `confirmation`, `invitation` or `prize`; `status`, `attempts` integer, `createdAt`, `updatedAt`; optional `providerId` (Resend ID/null), `acceptedAt`. Revocation can add `invitationRevokedAt`. Never contains full mail bodies, codes, raw invitation tokens or private delivery text. Records are retained after outbox deletion. Pre-extension confirmation jobs acquire metadata when processed but have no original createdAt. |
| `giveaway_confirmation_outbox/{messageId}` (extension) | Existing fields/lease/retry policy retained. Optional `kind` defaults to `confirmation` for old jobs. `invitation` jobs add `token` and `expiresAt`; `prize` jobs add `secret` and `entryId`. Both have `to`, `slug`, `title`, `prize`, `attempts`, `nextAt`, `purgeAt`, optional `lease`; confirmation-only provider/closesAt are not required for these kinds. |

Message IDs: verification `code_{challengeUUID}`; existing confirmation `{slug}_{entryId}`; invitation `invite_{tokenDigest}`; prize `prize_{tokenDigest}`. These are also stable references for future portal email-history links. Only the transient outbox and private claim record hold prize content; do not export those fields to list views.

Counter meanings:

- `verificationRequests`: a code challenge was successfully reserved in a transaction, even if email delivery later becomes uncertain.
- `successfulVerifications`: valid email proof accepted, including returning verified entrants.
- `completedEntries`: one new verified entry committed, never increased for proven duplicate entry attempts.
- `failedAttempts`: rejected requests/errors reaching payload processing, including invalid/missing App Check, validation, stale codes, bad/expired claim tokens and rate limits. Unknown token failures contribute only to global totals; known campaigns get scoped totals too. Transport/method/configuration rejections before payload processing are not counted. Telemetry failure is logged generically and does not mask the original error.
- `duplicateAttempts`: a valid verification for an existing entry or a repeated confirmed claim. A reused consumed verification code is a failed attempt, not a proven duplicate.
- `prizeClaims`: first successful claim only, committed atomically with claim status and any delivery job. This is not an email-delivery count.

These are operational backend counters, independent of the consent-gated browser Analytics integration. Success counters commit with the corresponding state transition. Counters begin when this code is released; they are not backfilled from older entries.

### Email lifecycle and delivery semantics

All giveaway templates, including the prize-access code email, use the existing Resend transport, GlitchRealm logo, HTML/text alternatives, Legal Center/privacy footer and exact sender **GlitchRealm Giveaways <giveaways@glitchrealm.ca>**. No game-management sender defaults changed.

Verification messages retain `sending` → `accepted` or `uncertain` history; a failure after provider acceptance can leave an uncertain status. They are not automatically resent because codes can be superseded. Users request a fresh code through the existing cooldown.

Confirmation/invitation/prize messages retain `queued` → `accepted` or `retrying` → `accepted`/`expired`. Invitations also expire at their claim deadline, even when the 23-hour retry window has not elapsed. The existing five-minute schedule now processes all three job kinds, with two-minute leases, bounded exponential backoff, deterministic Resend idempotency keys and a 23-hour maximum retry window. Expired prize jobs mark entry deliveryStatus expired for follow-up. A claim/entry remains successful even when mail fails. Do not automatically requeue expired jobs with new keys: provider acceptance may have occurred, and blindly resending could duplicate fulfilment.

**Accepted is not inbox delivery.** Provider IDs enable future Resend webhook reconciliation. This implementation does not install/configure a webhook and does not claim to detect delivered, bounced, opened or complained events. The Admin Portal integration must explicitly distinguish acceptance. There is no automatic physical fulfilment.

Retained claims/email history contain personal email addresses and (in claim records) valuable prize text. Include them in the existing participant-data retention/deletion process; no automatic retention period is invented. Keep entry/claim deduplication records for as long as re-entry/re-claim prevention is required. Do not delete entries with pending mail jobs. The transient outbox, challenges and hashed limits retain the existing cleanup behavior. Access is through authenticated backend only; no service-account material is shipped to either UI.

### Backend API and helpers

| Function/helper | Contract |
| --- | --- |
| Existing `/.netlify/functions/giveaway-entry` | Existing GET configuration and POST `request`/`verify` preserved. Link-only POST `{action:'claim-info', token}` returns only `{verificationRequired:true}` after availability checks. Private inspection and `{action:'claim', token, verificationToken, accepted:true}` require a short-lived proof issued by the prize email-code flow below. Authorized inspection returns claim-page copy, snapshotted title/prize, ISO expiresAt, claimed flag, ISO claimedAt/null and deliveryMode; claiming additionally returns `alreadyClaimed`. Both use existing App Check headers and same-origin requirements. No private recipient or token is returned. The vault integration adds safe reward metadata before claiming and the assigned prize details only after successful claiming; see the contract below. |
| New `/.netlify/functions/admin-giveaways` | Bearer Firebase ID token required; existing revoked-token verification and `admin===true` or `developer===true` authorization are reused. GET `?slug=...&after=...` returns giveaway title/status, claimPage, totals, up to 50 private entry summaries, next cursor/null and up to 100 email records. Entries include private email and claim status; only authorized admins receive them. |
| Admin POST `save-claim-page` | `{slug, action:'save-claim-page', claimPage:{heading,introduction,instructions,successMessage}}`; validates/allowlists fields, records author UID/time. |
| Admin POST `invite` | `{slug, action:'invite', entryId, expiresAt:ISO, secret?:string}`; selects an existing verified entrant, enforces winner places, queues invitation; returns `{invited:true}` (queued, not guaranteed delivered). |
| Admin POST `revoke` | `{slug, action:'revoke', entryId}`; only unclaimed invitations; invalidates token binding, cancels queued invitation mail, releases place, retains audit metadata. A message already in flight may still arrive, but its link is invalid. |
| Admin POST `mark-delivered` | `{slug, action:'mark-delivered', entryId}`; only claimed manual prizes; idempotently records actor/time; cannot overwrite the original deliveredAt. |
| [giveaway-claims.mjs](../../netlify/functions/lib/giveaway-claims.mjs) | `validateClaimPage`, `inviteGiveawayWinner` (trusted admin callers only), `makeGiveawayClaims` (rate-limited participant flow), `DEFAULT_CLAIM_PAGE`. Never expose inviteGiveawayWinner as an unauthenticated action. |
| [giveaway-operations.mjs](../../netlify/functions/lib/giveaway-operations.mjs) | `countOperation(tx, db, slug, names, now)` uses atomic increments; `queueGiveawayMail(tx, db, id, job, now)` atomically creates an outbox job plus retained history. |
| Existing scheduled `giveaway-confirmations` | No second scheduler: retries confirmation/invitation/prize jobs and cleans expired operational records. Existing deliverConfirmation/retryGiveawayConfirmations names remain for compatibility. |

The admin endpoint limits JSON bodies to 16 KiB; participant requests remain 4 KiB. CORS supports the main site and existing `admin.glitchrealm.ca`, plus same-origin runtime previews; there are no wildcard credentialed origins. Keep the existing hosting function routing available to the Admin Portal.

No new composite index is required: claim/entry lookups use document IDs; entry pagination uses document ID ordering; email listing uses one equality filter on slug and document-ID ordering; the existing outbox/expiry queries remain. Preserve default single-field indexing for these queried fields.

### Validation and release boundaries

The expanded Firestore emulator suite covers client privacy (including admin-claim clients), existing entry/verification/closing behavior, concurrent winner-place allocation, concurrent claims, expiry, cancellation, revocation/reissue, custom page text, manual fulfilment timestamps, operational counters, delivery retry/idempotency and claim abuse limits. The full suite passed 63 tests. All sends use a captured transport and a demo Firebase project, not production recipients or giveaway records. The full site build and modern Netlify runtime checks passed. A local browser smoke test with mocked App Check/API responses covered custom claim copy, fragment removal, explicit claim confirmation, and a 390px mobile viewport without horizontal overflow. A temporary legacy-portal prototype was browser-tested and then removed after the owner identified it as the wrong portal. The correct Admin Portal UI is a separate integration deliverable; only its backend contract is included here. Live end-to-end Resend/App Check claim verification still requires an approved release and controlled recipient.


### Production deployment — December 31, 2026

- Published the Main Site release at **2026-12-31 18:22:22 UTC**. Netlify production deploy: `6b369d1d826b4e95c06977ac`, verified as the published `ready` deploy for `glitchrealm.ca` through the Netlify API. [Deployment details](https://app.netlify.com/projects/glitchrealm/deploys/6b369d1d826b4e95c06977ac).
- The production-context Netlify build, all 63 emulator tests, main-site checks and function-runtime check passed. Functions were packaged for Node.js 22. The local deployment bundle includes Linux x64 Sharp/libvips dependencies so the unrelated existing game-submission function retains Linux runtime compatibility; source dependency manifests were not changed.
- Deployed only the three new explicit private-collection deny blocks onto the current live Firestore rules, preserving all other live rules. Verified published ruleset `projects/shared-sign-in/rulesets/9924d11e-9185-4998-806d-70177282ddda` exactly matches that validated nine-line overlay. Do not assume the complete repository rules file now matches production: unrelated pre-existing differences remain and were intentionally not deployed.
- Read-only live HTTP checks passed: homepage 200; `/claim-prize` 200 with noindex/noarchive and no-referrer metadata, and no Main Site GA4 loader; giveaway verification configuration 200 with its App Check site key configured; unauthenticated admin API access 403; approved Admin Portal CORS preflight 204.
- No test entry, winner invitation or claim was created in production, and no test email was sent. Successful real-recipient claim/delivery remains untested in production.
- The existing checked-in Analytics approval and production-only build flag were already enabled before this giveaway release and were left unchanged. This release did not change GA4 configuration or consent behavior.
- Removed the temporary UI changes to the wrong legacy portal before building and deploying. The correct Admin Portal UI remains a separate integration using the API contract above; its backend is now deployed.


## Separate Admin Portal prize-vault integration

### Source of truth and scope

The actual implementation was inspected in the separate **GlitchRealm-Admin-INTERNAL** repository’s active giveaway-management worktree, specifically `netlify/lib/giveaway-prizes.mts` and `netlify/lib/giveaway-draw.mts`. No file in that Admin Portal repository or its worktrees was modified. Its existing passkey checks, capability grants, encrypted inventory, immutable draw and assignment controls remain authoritative. This integration changes only the Main Site’s participant claim flow and its existing authenticated management API.

| Existing Admin Portal record | Fields consumed by the Main Site |
| --- | --- |
| `giveaway_admin/{authoringId}` | Reserved public `slug`; authoring record must exist and not have `deletedAt`. |
| `giveaway_admin/{authoringId}/prizes/{prizeId}` | `type` = `gift_card`, `license_key`, `redemption_link` or `other`; `label` (safe inventory label, max 100 chars); `assignedEntryId`; `encrypted` map containing `version:1`, base64 `iv`, `tag` and `ciphertext`. |
| `giveaway_private/{slug}` | `authoringId` must match the authoring document and the winner’s assignment. |
| `giveaway_private/{slug}/giveaway_draws/primary` | `winners` must include the verified entry ID. The claim flow never draws or replaces winners. |
| `giveaway_private/{slug}/winner_prizes/{entryId}` | `authoringId`, `prizeId`, `status` (initially `reserved_not_sent`), plus existing `assignedAt`/`assignedBy`. The prize must be assigned to this exact entry, never a caller-supplied prize ID. |

AES-256-GCM interoperability preserves the Portal’s exact authenticated-data binding: the UTF-8 document path `giveaway_admin/{authoringId}/prizes/{prizeId}`. The Main Site never uses the entry HMAC key to decrypt prizes and never generates a replacement vault key.

### Participant and email behavior

- Invitation creation automatically detects the selected winner’s existing vault reservation. With an assigned vault prize, private delivery text must be omitted; a conflicting manual override is rejected. Safe label/type metadata and an encrypted snapshot are bound to the claim. No prize details appear in the invitation email.
- Existing invitation links can pick up a vault assignment created after that invitation, provided ownership, draw and entry bindings are valid and there is no conflicting legacy manual delivery text. If an older manual claim was already confirmed without its vault prize, the first valid inspection attaches and fulfils that assignment exactly once, retaining the original claimedAt and without incrementing prizeClaims again. Opening an unclaimed link still does not confirm it or reveal details.
- After email verification and before claim confirmation, the claim page shows **Your assigned prize**, its label and type. `claim-info` includes `reward:{type,label}` only. There is no plaintext, encrypted envelope or private Firestore identifier in that response.
- On explicit confirmation, the server authenticates and decrypts the assigned envelope before any claim state changes. It atomically records the claim, reservation and inventory timestamps, increments the claim counter, and queues one delivery email. The response adds `reward.details`; the page displays those details as text with an explicit copy action.
- A `redemption_link` can additionally produce a **Redeem prize** link only when the entire value is an HTTPS URL with no embedded username/password. It opens with noopener/noreferrer. Other details remain text, never executable HTML.
- A valid link to an already-claimed prize can retrieve the same details again while the existing campaign and assignment checks still pass. Repeated confirmation does not create a second delivery email. Legacy manual delivery text remains email-only, preserving its original response contract.
- Secrets are cleared from the DOM on pagehide and refetched through the protected API after a back/forward-cache restore. Nothing is written to local/session storage, Analytics, email-history records or logs. Copy occurs only through the explicit button.
- The existing email queue and five-minute retry schedule decrypt the snapshot only in server memory when composing the branded delivery email. Vault-origin jobs contain encrypted reward data, not a new plaintext `secret` copy. Missing/wrong keys, altered envelopes, changed ownership or changed assignment fail closed without consuming an unclaimed prize.

### Additional fields written

| Record | Added fields / transitions |
| --- | --- |
| `giveaway_claims/{tokenDigest}` | Optional `reward:{source:'admin_vault',authoringId,prizeId,type,label,encrypted}`. This is an encrypted delivery snapshot, not an independently editable inventory. `deliveryMode` becomes `email` for vault prizes. |
| Entry document | After claiming: `prizeId`, `prizeType`, `prizeLabel`, existing `claimedAt`, `claimStatus`, `deliveryStatus`, `deliveryAcceptedAt`. No plaintext prize details. |
| Winner assignment | Invitation: `status:'invited'`, `claimId`, `invitedAt`. Claim: `status:'claimed'`, `claimedAt`, `deliveryStatus:'queued'`. Provider acceptance: `deliveryStatus:'accepted'`, `deliveryAcceptedAt`; retry expiry: `deliveryStatus:'expired'`. Revoking an unclaimed invitation restores `reserved_not_sent` and removes its claimId/invitedAt, without unassigning the prize. |
| Inventory prize document | On claim: `claimId`, `claimedAt`, `deliveryStatus:'queued'`. Later `deliveryStatus` and `deliveryAcceptedAt` follow the provider result. Existing assignedEntryId and ciphertext are not replaced. Acceptance does not mean confirmed inbox delivery. |
| Prize outbox job | Vault jobs use `reward` with the same encrypted snapshot, plus the existing entryId and mail metadata. No raw vault key or plaintext vault details are stored here. |

No new Firebase collection, index or permission change is required: the established authoring/private/claim/outbox rules already deny client access. The new server helper is [giveaway-prizes.mjs](../../netlify/functions/lib/giveaway-prizes.mjs); the shared [giveaway-error.mjs](../../netlify/functions/lib/giveaway-error.mjs) keeps existing EntryError imports compatible without circular dependencies.

### Vault production configuration and release

The Main Site must receive **the same existing** `GLITCHREALM_GIVEAWAY_VAULT_KEY` that encrypts the Admin Portal’s inventory, with Production context, Functions-only scope, and **Contains secret values** enabled. Do not store it in source control, publish output, netlify.toml, build variables or browser code. Do not paste the key into chat. Do not rotate the Portal’s key, replace its ciphertext, import an entire environment, or copy Netlify’s masked placeholder.

Initial control-plane inspection found the existing production Functions-only secret on the separate Admin Portal and no matching variable on the Main Site. The owner subsequently confirmed provisioning the original value on the Main Site. Read-only metadata checks verified a production secret; its initially broader Builds/Functions/Runtime scope was restricted to Functions only using the supported CLI scope-update operation without supplying or replacing its value. Production-only context and the secret flag were verified again. Netlify’s Secrets Controller does not return the plaintext through the UI/CLI/API, so matching actual values is based on the owner’s confirmation, not a claimed plaintext comparison. No production prize, assignment, draw, entry or claim was read or modified, and no test email was sent. The deployment receipt below records the published release once verified.

### Verification

The full emulator suite passed **71 tests**, including a fixed interoperability fixture generated using the actual separate Admin Portal’s sealing function, vault-origin claims and email delivery, concurrent claim idempotency, no pre-claim disclosure, missing/wrong keys, tampering, wrong ownership/draw/entry bindings, existing-link assignment discovery, idempotent fulfilment of previously confirmed manual claims, revocation/reissue and encrypted outbox retries. The full Main Site build and function-runtime check passed. Browser fixtures additionally verify the label-only preview, explicit post-claim reveal, copy action and token removal without contacting production participant APIs.


## Current claim access: winner email code required

**This section supersedes the link-only authorization behavior described in historical release evidence above.** The original invitation URLs and claim documents remain valid, but possession of a forwarded invitation alone cannot view custom/private claim data, claim a prize, reveal an already-claimed prize, or trigger legacy vault fulfilment. No account is required.

### Flow and API contract

All participant requests continue to use `/.netlify/functions/giveaway-entry` with same-origin JSON, a trusted Netlify client IP and a fresh limited-use App Check token. Request bodies remain limited to 4 KiB. Existing entry `request`/`verify` actions are unchanged.

| Action | Request and result |
| --- | --- |
| `claim-info` without email proof | `{action:'claim-info',token}` checks invitation status, campaign availability, deadline and entry binding, then returns **only** `{verificationRequired:true}`. It does not disclose the recipient, title, custom copy, claim status, timestamps, assignment label/type, encrypted data or prize details, and does not send email or create a claim. |
| `claim-request-code` | `{action:'claim-request-code',token}` sends a cryptographically random six-digit code to the email on the verified entry. The email must still match the claim’s snapshotted recipient. Caller-supplied email/to fields are ignored. Returns `{challengeId,retryAfter:60}` and optionally `deliveryUncertain:true`; never returns the code or email address. |
| `claim-verify-code` | `{action:'claim-verify-code',token,challengeId,code}` consumes a valid unexpired code atomically once, returning `{verified:true,verificationToken,verificationExpiresAt}`. Concurrent verification/replay cannot issue a second proof from that code. Verification itself does not claim the prize. |
| Verified `claim-info` | `{action:'claim-info',token,verificationToken}` requires a valid claim/email-bound proof before any private response or vault read/reveal. Returns the existing private information with `emailVerified:true`. An already-claimed prize may reveal its details; an unclaimed one still exposes metadata only. |
| Verified `claim` | `{action:'claim',token,verificationToken,accepted:true}` requires current email proof and explicit confirmation before the existing atomic claim/assignment/outbox logic. Repeated confirmed claims do not duplicate delivery. |

An absent proof on a claim, or an invalid/expired/wrong-claim proof on private inspection, returns 403. Existing invalid/revoked/unavailable/expired-invitation responses remain enforced before issuing or accepting proof. Changing the verified entry email invalidates its old challenge/session binding and requires administrative review rather than silently redirecting messages.

### Lifetime and request limits

- Codes are valid for **up to 10 minutes** and can be verified once. A replacement challenge invalidates the previous code/challenge combination; no plaintext code is retained in Firebase.
- **Five guesses per challenge**, enforced transactionally, including concurrent requests. A consumed or exhausted challenge cannot be used even with the correct numeric code.
- **60-second resend cooldown per invitation**, **four sends per verified email/hour** across claims, **20 sends per IP/hour**, and a **global 240 claim-code sends/hour** budget. The existing general claim-request IP limit of **60/hour** also covers inspection, code requests, verification and claims. Rate-limit failures return 429 and Retry-After.
- Verification grants an independent, random 32-byte, opaque access proof for **10 minutes**. For an unclaimed invitation, both the code and access proof are additionally capped at its original claim deadline; neither extends it. The existing already-claimed inspection-after-deadline behavior is retained, but now always requires fresh email verification.
- The invitation digest, current verified entry email and session expiry are rechecked in the transaction before private data or claim changes. Revocation, replacement invitation bindings, cancellation/draft status and changed assignments still fail closed. No administrative/passkey/vault controls were changed.

### Firebase records and cleanup

No new collections, indexes, credentials or secrets are introduced. Existing private client-denial rules and five-minute cleanup are reused:

| Existing private collection / document | Additional fields |
| --- | --- |
| `giveaway_challenges/claim_{claimDigest}` | `kind:'claim_access'`, `claimId`, `challengeId` UUID, `emailBinding` keyed digest, `codeHash` keyed digest bound to claim/email/challenge/code, `attempts`, `sentAt`, `expiresAt`. Successful verification replaces it with a consumed marker containing kind/claimId/challengeId/sentAt/expiresAt/consumedAt and **no codeHash**. Cleanup uses the existing expiresAt query. Entry-verification challenge IDs have a separate namespace and are unaffected. |
| `giveaway_rate_limits/claim_session_{keyedDigest}` | `kind:'claim_access'`, `claimId`, `emailBinding`, `count:1`, `resetAt` (proof expiry). The document ID is an HMAC bound to the random proof and claim, not the raw proof. Existing resetAt cleanup applies. |
| `giveaway_rate_limits/{bucketDigest}` | Existing count/resetAt shape, with distinct keyed `claim-send-ip`, `claim-send-email` and `claim-send-global` namespaces. No raw address or recipient is stored in bucket IDs. |
| `giveaway_email_records/claim-code_{challengeUUID}` | Existing retained mail-history fields; new `kind:'claim_verification'`, status `sending` → `accepted` or `uncertain`, attempts 1, timestamps and optional providerId. Contains no code, proof, email body or prize details. |
| Scoped/global operational totals | New counters `claimVerificationRequests` and `claimSuccessfulVerifications`, distinct from entry-verification counters. Requests count a committed code reservation; successful verifications count a consumed code and issued proof. Existing failedAttempts records rejected requests. |

Code challenges and sessions use the existing stable GIVEAWAY_HMAC_KEY with separate purpose/domain inputs. This implementation does not modify or rotate that key or the vault key. Missing/uncertain code delivery never authorizes access; the challenge cooldown and quotas remain in effect. Codes are not put in the retry outbox, where an obsolete code could otherwise be resent after replacement.

### Email and browser behavior

The new HTML/plain-text **prize access code** template uses the existing Resend sender **GlitchRealm Giveaways <giveaways@glitchrealm.ca>**, logo and professional branding. It contains the code and expiry guidance but no invitation token, prize secret or automatic verification link. Invitation email copy now explains that a winner-email code is also required. Neither message subscribes recipients to marketing.

The page validates link availability and shows a generic email gate first. Merely loading it never sends a code. Explicitly requesting a code enables the six-digit form, resend countdown and verification action. Custom/private data and claim controls stay hidden until the server issues a valid proof. The browser retains that proof only in module memory, never in the URL, cookies, localStorage or sessionStorage. Reloading/returning after pagehide requires fresh verification. Session expiry clears the proof, code fields, custom copy, private metadata, prize text, redemption link and claim controls. Late private responses are discarded after proof expiry or replacement. Copy is blocked when access has expired.

The former legacy-claim attachment path is also behind the email gate: opening a forwarded link cannot attach/reveal/email a stored vault prize. Once the actual recipient verifies, the existing one-time legacy fulfilment still preserves the original claim time and delivery idempotency.

### Verification and release boundaries

**81 emulator tests passed** with captured email transports and the demo Firebase project. Security-specific cases cover link-only access before/after claims, recipient substitution, code/hash/history privacy, single-use/concurrent verification, cooldown/resend/guess limits, IP/global/recipient budgets, code/proof/deadline expiry, proof transfer to another invitation, winner-email changes, revocation/replacement, gated legacy fulfilment, uncertain delivery and existing vault/idempotency regressions. The full site build, Node.js 22 function bundles and runtime checks passed. Mocked browser checks covered the generic link-only gate, wrong-code rejection, successful verification/claim/reveal, a forwarded/reopened link requiring verification again, and discarding private responses that arrive after access expires. This update does not change secrets or deploy any configuration/code, and sends no real emails.
