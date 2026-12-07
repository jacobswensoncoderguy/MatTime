// Supabase Edge Function: stripe-webhook
// Keeps public.subscriptions in step with Stripe. Deploy with --no-verify-jwt (Stripe can't send a Supabase token).
// Secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase).
// The Payment Link / Checkout must pass the signed-in user's id as client_reference_id.
import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { httpClient: Stripe.createFetchHttpClient() });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function rowFromSubscription(sub: { id: string; customer: string | { id: string }; status: string; current_period_end?: number; items?: { data?: { current_period_end?: number }[] } }) {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;   // newer API versions keep it on the item
  return {
    stripe_subscription: sub.id,
    stripe_customer: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
    status: sub.status,
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
    updated_at: new Date().toISOString(),
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const sig = req.headers.get("stripe-signature");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, sig ?? "", Deno.env.get("STRIPE_WEBHOOK_SECRET")!);
  } catch (_e) {
    return new Response("bad signature", { status: 400 });
  }
  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object as Stripe.Checkout.Session;
      const uid = s.client_reference_id ?? "";
      if (s.mode !== "subscription" || !UUID.test(uid) || !s.subscription) return new Response("ignored", { status: 200 });
      const sub = await stripe.subscriptions.retrieve(typeof s.subscription === "string" ? s.subscription : s.subscription.id);
      const { error } = await db.from("subscriptions").upsert({ user_id: uid, ...rowFromSubscription(sub as never) }, { onConflict: "user_id" });
      if (error) throw error;
    } else if (event.type.startsWith("customer.subscription.")) {
      const sub = event.data.object as Stripe.Subscription;
      const { error } = await db.from("subscriptions").update(rowFromSubscription(sub as never)).eq("stripe_subscription", sub.id);
      if (error) throw error;
    }
    return new Response("ok", { status: 200 });
  } catch (e) {
    console.error(e);
    return new Response("retry", { status: 500 });   // Stripe retries on 5xx
  }
});
