# Mat Time platform beta (not live)

Multi-school Mat Time with parent sign-in and a $4.99/mo beta subscription. Nothing here touches the live app:
GitHub Pages serves main's index.html, and this folder only builds a separate page for a separate staging database.

- sql/001_multi_school.sql: schools, join codes, memberships, per-school data, follows, subscriptions, access rules (RLS).
- functions/stripe-webhook: keeps subscriptions in step with Stripe (deploy with --no-verify-jwt).
- web/gate.js: email-code sign-in, join code, paywall, wrestler name; starts the app when the parent has access.
- web/shim.js: the app's data layer, scoped to the parent's school.
- build.py: makes dist/index.html from main's index.html for a given staging project and payment link.
- tests/: rls_test.sql (17 checks), webhook_test.ts (5), gate_test.js (23). All run locally against fakes, not a real Supabase or Stripe.

Not built yet: Flo poller per school (live one is hard-wired to Eagle), push alerts per parent, auto-created meets.
