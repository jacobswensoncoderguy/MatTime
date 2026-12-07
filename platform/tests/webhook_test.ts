// Local test for functions/stripe-webhook. Run: deno run -A platform/tests/webhook_test.ts
// Fakes Supabase's REST API on :54329 and checks what the function writes. Never touches Stripe or a real project.
import Stripe from "npm:stripe@17";
const SECRET = "whsec_test_local";
const writes: { method: string; url: string; body: unknown }[] = [];
const fake = Deno.serve({ port: 54329, onListen() {} }, async (r) => {
  writes.push({ method: r.method, url: r.url, body: r.body ? await r.json().catch(() => null) : null });
  return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
});
Deno.env.set("STRIPE_SECRET_KEY", "sk_test_fake");
Deno.env.set("STRIPE_WEBHOOK_SECRET", SECRET);
Deno.env.set("SUPABASE_URL", "http://127.0.0.1:54329");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-key");
await import("../functions/stripe-webhook/index.ts");   // starts the function on :8000
const stripe = new Stripe("sk_test_fake");
async function send(payload: unknown, good = true) {
  const body = JSON.stringify(payload);
  const header = await stripe.webhooks.generateTestHeaderStringAsync({ payload: body, secret: good ? SECRET : "whsec_wrong" });
  const res = await fetch("http://127.0.0.1:8000", { method: "POST", body, headers: { "stripe-signature": header } });
  return { status: res.status, text: await res.text() };
}
const ok = (c: boolean, m: string) => console.log((c ? "PASS " : "FAIL ") + m);
const subEvt = (status: string) => ({ id: "evt_1", object: "event", type: "customer.subscription.updated",
  data: { object: { id: "sub_123", object: "subscription", customer: "cus_9", status, items: { data: [{ current_period_end: 1798761600 }] } } } });

let r = await send(subEvt("active"), false);
ok(r.status === 400 && writes.length === 0, "forged signature rejected, nothing written");
r = await send(subEvt("past_due"));
const w = writes.at(-1)!;
ok(r.status === 200 && w.method === "PATCH" && w.url.includes("stripe_subscription=eq.sub_123"), "subscription update patches the right row");
const b = w.body as Record<string, string>;
ok(b.status === "past_due" && b.stripe_customer === "cus_9" && b.current_period_end === "2027-01-01T00:00:00.000Z", "status, customer and period end mapped");
const n = writes.length;
r = await send({ id: "evt_2", object: "event", type: "checkout.session.completed", data: { object: { id: "cs_1", object: "checkout.session", mode: "subscription", client_reference_id: "not-a-uuid", subscription: "sub_123" } } });
ok(r.status === 200 && writes.length === n, "checkout without a valid user id is ignored");
r = await send({ id: "evt_3", object: "event", type: "invoice.paid", data: { object: { id: "in_1", object: "invoice" } } });
ok(r.status === 200 && writes.length === n, "unrelated events are acknowledged and ignored");
await fake.shutdown();
Deno.exit(0);
