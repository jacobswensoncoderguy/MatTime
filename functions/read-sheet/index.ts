// Reads photos of a wrestling bout sheet and returns the bouts as structured rows.
// Uses Google Gemini (vision). Needs the GEMINI_API_KEY secret set in Supabase.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-mt-pin",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const SCHEMA = {
  type: "OBJECT",
  properties: {
    sections: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          label: { type: "STRING" },
          mat: { type: "STRING" },
          bouts: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                weight: { type: "STRING" },
                home: { type: "STRING" },
                opponent: { type: "STRING" },
                unsure: { type: "BOOLEAN" },
              },
              required: ["weight", "home", "opponent"],
            },
          },
        },
        required: ["label", "bouts"],
      },
    },
  },
  required: ["sections"],
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return json({ error: "no_key", message: "GEMINI_API_KEY is not set in Supabase Edge Function secrets" }, 503);
  let body: { images?: { mime: string; data: string }[]; home?: string };
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const imgs = (body.images || []).slice(0, 6);
  if (!imgs.length) return json({ error: "no_images" }, 400);
  if (imgs.reduce((a, i) => a + (i.data?.length || 0), 0) > 14_000_000) return json({ error: "too_big" }, 413);
  const home = (body.home || "Eagle").slice(0, 60);

  const prompt =
    `These photos are printed bout sheets for a middle-school wrestling dual meet, one or more pages, possibly with handwritten edits. ` +
    `The home team for this app is "${home}". Return every bout row in the order printed, grouped into sections.\n` +
    `- One section per sheet or heading. label = the level written on it (use "JV" for Junior Varsity, "Varsity" for Varsity). If a sheet has no level heading, label it "Bouts". ` +
    `If a mat number is written on or next to the sheet (e.g. "Mat 1", "Mat #2"), put it in mat as just the number; otherwise leave mat empty.\n` +
    `- Rows marked "Extra" are still bouts: include them in printed order.\n` +
    `- weight = the weight class number (e.g. "110", or "HWT").\n` +
    `- home = the ${home} wrestler's name, opponent = the other team's wrestler, with school names removed.\n` +
    `- Handwriting: if a printed name is crossed out and another name is written in, use the written name. If a name is crossed out with nothing written in, use "". If a whole row is crossed out, leave the row out.\n` +
    `- Write "Unknown" where the sheet says Unknown. Copy spellings exactly; set unsure=true on a row if any name was hard to read.`;

  const parts: unknown[] = [{ text: prompt }];
  for (const i of imgs) parts.push({ inlineData: { mimeType: i.mime || "image/jpeg", data: i.data } });
  const payload = {
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
  };
  const models = [Deno.env.get("GEMINI_MODEL"), "gemini-flash-latest", "gemini-2.5-flash"].filter(Boolean) as string[];
  let last = "";
  for (const m of models) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
    });
    const t = await r.text();
    if (r.status === 404) { last = `model ${m} not found`; continue; }
    if (!r.ok) return json({ error: "gemini_" + r.status, message: t.slice(0, 400) }, 502);
    try {
      const d = JSON.parse(t);
      const txt = d?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("") || "";
      const out = JSON.parse(txt);
      return json({ model: m, ...out });
    } catch {
      return json({ error: "parse", message: t.slice(0, 400) }, 502);
    }
  }
  return json({ error: "no_model", message: last }, 502);
});
