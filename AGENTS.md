# GlitchRealm project instructions

## Google Analytics

- Use only the GlitchRealm GA4 property `properties/571813493` for this project. Supply that exact resource (or numeric ID `571813493` where required) on every Analytics request. Use only streams and child resources verified to belong to that property.
- The configured OAuth user can access other properties. Do not list all accounts or properties, query another property, or use an unscoped Analytics operation. Verify access with `get_property_details` for `properties/571813493`, not `get_account_summaries`.
- Do not change GA4 configuration until the user explicitly approves the proposed changes. Keep credentials outside source control, and use Analytics APIs rather than visiting production to test the integration.
- Follow the [Analytics implementation specification](docs/guides/analytics-implementation.md) for event names, traffic exclusions, and future site and portal work. Keep personal IP addresses out of the repository. Permanent filter activation requires separate explicit approval.
- Code may be merged for Legal Center review while the checked-in [Analytics release gate](config/analytics-release.json) is off. Do not change the gate, start a deployment manually, or enable collection before the owner confirms the Legal Center updates and the production-only Netlify build flag and explicitly approves the release.
