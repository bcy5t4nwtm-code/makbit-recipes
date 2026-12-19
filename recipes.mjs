import { getStore } from "@netlify/blobs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const lines = (v) => (Array.isArray(v) ? v.slice(0, 200).map((x) => str(x, 2000)).filter(Boolean) : []);
const safeId = (v, max = 60) => str(v, max).replace(/[^\w-]/g, "");

function clean(body) {
  if (!body || !Array.isArray(body.recipes) || body.recipes.length > 2000) return null;
  return body.recipes
    .map((r) => ({
      id: safeId(r.id, 40),
      title: str(r.title, 200).trim(),
      cat: safeId(r.cat, 40),
      desc: str(r.desc, 3000),
      ing: lines(r.ing),
      steps: lines(r.steps),
      tip: str(r.tip, 3000),
      img: safeId(r.img),
    }))
    .filter((r) => r.id && r.title);
}

// כניסה למטבח: שם משתמש (ADMIN_USER) וסיסמה (ADMIN_TOKEN) שמוגדרים ב-Netlify.
// אם לא הוגדרה סיסמה – כל אחד יכול להוסיף ולערוך.
const dec = (v) => { try { return decodeURIComponent(v || ""); } catch { return ""; } };
const allowed = (req) => {
  const token = process.env.ADMIN_TOKEN;
  const user = process.env.ADMIN_USER;
  if (!token) return true;
  if (dec(req.headers.get("x-admin-token")) !== token) return false;
  if (user && dec(req.headers.get("x-admin-user")).trim() !== user.trim()) return false;
  return true;
};

async function photos(req, url) {
  const store = getStore("photos");
  if (req.method === "GET") {
    const id = safeId(url.searchParams.get("id"));
    const found = id && (await store.getWithMetadata(id, { type: "arrayBuffer" }));
    if (!found) return new Response("not found", { status: 404 });
    return new Response(found.data, {
      headers: {
        "content-type": (found.metadata && found.metadata.type) || "image/jpeg",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }
  if (req.method === "POST") {
    if (!allowed(req)) return json({ error: "bad_token" }, 401);
    const type = req.headers.get("content-type") || "";
    if (!/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: "bad_type" }, 400);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 5 * 1024 * 1024) return json({ error: "too_big" }, 400);
    const id = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await store.set(id, buf, { metadata: { type } });
    return json({ ok: true, id });
  }
  return json({ error: "method" }, 405);
}

export default async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/api/photo") return photos(req, url);

  const store = getStore("recipes");

  if (req.method === "GET") {
    // אם עוד לא נשמר כלום – האתר משתמש במתכונים שבתוך index.html
    const data = (await store.get("all", { type: "json" })) || { recipes: null };
    return json(data);
  }

  if (req.method === "POST") {
    if (!allowed(req)) return json({ error: "bad_token" }, 401);

    let body;
    try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
    if (body && body.check) return json({ ok: true });

    const recipes = clean(body);
    if (!recipes) return json({ error: "bad_data" }, 400);

    const prev = await store.get("all", { type: "json" });
    if (prev && Array.isArray(prev.recipes)) {
      // הגנה 1: אם מישהו אחר שמר בינתיים – לא דורסים
      if (prev.v && body.v !== prev.v) return json({ error: "conflict" }, 409);
      // הגנה 2: לא מוחקים יותר ממתכון אחד בשמירה אחת
      const keep = new Set(recipes.map((r) => r.id));
      const removed = prev.recipes.filter((r) => !keep.has(r.id)).length;
      if (removed > 1) return json({ error: "too_many_removed" }, 400);
      // הגנה 3: גיבוי של הגרסה הקודמת לפני כל שמירה
      await store.setJSON("backup-" + new Date().toISOString(), prev);
    }

    const v = Date.now().toString(36);
    await store.setJSON("all", { v, recipes });
    return json({ ok: true, v, count: recipes.length });
  }

  return json({ error: "method" }, 405);
};

export const config = { path: ["/api/recipes", "/api/photo"] };
