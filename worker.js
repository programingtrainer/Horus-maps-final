const DEFAULT_CONFIG = {
  schemaVersion: 1,
  app: { name: "HorusMaps", minimumSupportedVersion: 1 },
  map: {
    styleUrl: "https://tiles.openfreemap.org/styles/liberty",
    initialZoom: 2.0,
    showBuildings3D: true,
    language: "device"
  },
  features: {
    currentLocation: true,
    search: true,
    nearbyPlaces: false,
    routing: false,
    categories: false
  },
  ui: { showWelcomePanel: true },
  refresh: { intervalSeconds: 300 }
};

const DEVELOPER_PLANS = [
  { planId: "free", name: "FREE", price: "$0 / month", requestLimit: 10000, projectLimit: 1, apiKeyLimit: 3, description: "للتجربة والتطوير الأولي، مع إمكانية اختبار واجهات Horus." },
  { planId: "starter", name: "STARTER", price: "$15 / month", requestLimit: 50000, projectLimit: 2, apiKeyLimit: 10, description: "للمطورين المستقلين والمشاريع الصغيرة." },
  { planId: "plus", name: "PLUS", price: "$35 / month", requestLimit: 100000, projectLimit: 3, apiKeyLimit: 20, description: "للتطبيقات الناشئة والاستخدام التجاري المحدود." },
  { planId: "pro", name: "PRO", price: "$99 / month", requestLimit: 500000, projectLimit: 10, apiKeyLimit: 100, description: "للمنتجات النامية والتكاملات متعددة الخدمات." },
  { planId: "business", name: "BUSINESS", price: "$249 / month", requestLimit: 2000000, projectLimit: 25, apiKeyLimit: 500, description: "للشركات والمنتجات ذات حركة الاستخدام المرتفعة." },
  { planId: "enterprise", name: "ENTERPRISE", price: "Custom pricing", requestLimit: 10000000, projectLimit: 100, apiKeyLimit: 2000, description: "حلول مؤسسية مخصصة مع حدود واتفاقية خدمة حسب العقد." }
];

async function getActiveDeveloperPlan(db, userId) {
  const row = await db.prepare(
    "SELECT plan_id FROM developer_subscriptions WHERE user_id = ? AND status = 'active' AND (ends_at IS NULL OR ends_at > ?) ORDER BY created_at DESC LIMIT 1"
  ).bind(userId, new Date().toISOString()).first();
  return DEVELOPER_PLANS.find(plan => plan.planId === row?.plan_id) || DEVELOPER_PLANS[0];
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match, Authorization, X-Horus-API-Key",
  "Access-Control-Max-Age": "86400"
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function normalizeEmailUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function isValidEmailUsername(value) {
  return /^[a-z0-9](?:[a-z0-9._-]{1,22}[a-z0-9])$/.test(value) &&
    !value.includes("..") && !value.includes(".-") &&
    !value.includes("-.");
}

function passwordStrength(password) {
  const groups = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ].filter(Boolean).length;
  if (password.length < 8 || groups < 2) return "weak";
  return password.length >= 12 && groups >= 3 ? "strong" : "medium";
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return toBase64Url(new Uint8Array(bits));
}

async function readJson(request) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 8192) throw new Error("Request too large");
  return await request.json();
}

function randomSessionToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(digest));
}

async function createSession(env, userId) {
  const token = randomSessionToken();
  const tokenHash = await sha256Base64Url(token);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await env.HORUS_USERS.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, tokenHash, expiresAt).run();
  return { token, expiresAt };
}

async function getAuthenticatedUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
  if (!match) return null;
  const tokenHash = await sha256Base64Url(match[1]);
  return await env.HORUS_USERS.prepare(
    "SELECT u.id, u.first_name, u.last_name, u.phone, u.email, u.password_hash, u.password_salt, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1"
  ).bind(tokenHash, new Date().toISOString()).first();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "horus-maps-final", apiVersion: 1 });
    }

    if (url.pathname === "/v1/config" && request.method === "GET") {
      try {
        const stored = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:remote-config:v1")
          : null;
        const config = stored ? JSON.parse(stored) : DEFAULT_CONFIG;
        return json({ ok: true, config, source: stored ? "kv" : "default" });
      } catch {
        return json({ ok: false, error: "Configuration unavailable" }, 503);
      }
    }

    if (url.pathname === "/v1/auth/email-availability" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      let registerStage = "request_parse";
      try {
        const body = await readJson(request);
        const username = normalizeEmailUsername(body.username);
        if (!isValidEmailUsername(username)) {
          return json({ ok: false, available: false, error: "اسم البريد غير صالح. استخدم 3 إلى 24 حرفًا إنجليزيًا أو أرقامًا أو نقطة أو شرطة." }, 400);
        }
        const email = username + "@horus.com";
        const existing = await env.HORUS_USERS
          .prepare("SELECT 1 AS found FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
          .bind(email)
          .first();
        return json({ ok: true, available: !existing, email });
      } catch {
        return json({ ok: false, error: "تعذر التحقق من البريد الآن. حاول مرة أخرى." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/register" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      let registerStage = "request_parse";
      try {
        const body = await readJson(request);
        const firstName = String(body.firstName || "").trim();
        const lastName = String(body.lastName || "").trim();
        const phone = String(body.phone || "").trim();
        const username = normalizeEmailUsername(body.username);
        const password = String(body.password || "");
        const email = username + "@horus.com";

        if (firstName.length < 2 || firstName.length > 50 || lastName.length < 2 || lastName.length > 50) {
          return json({ ok: false, error: "يرجى إدخال الاسم الأول واسم العائلة بشكل صحيح." }, 400);
        }
        if (phone.length > 24 || (phone && !/^\+[1-9][0-9]{6,14}$/.test(phone))) {
          return json({ ok: false, error: "رقم الهاتف الدولي غير صالح." }, 400);
        }
        if (!isValidEmailUsername(username)) {
          return json({ ok: false, error: "اسم بريد Horus غير صالح." }, 400);
        }
        if (password.length > 128) {
          return json({ ok: false, error: "كلمة المرور طويلة جدًا. الحد الأقصى 128 حرفًا." }, 400);
        }
        if (passwordStrength(password) === "weak") {
          return json({ ok: false, error: "كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل ومزيجًا من أنواع مختلفة من الرموز." }, 400);
        }

        registerStage = "password_hash";
        registerStage = "password_hash";
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const passwordHash = await hashPassword(password, salt);
        const userId = crypto.randomUUID();
        const saltEncoded = toBase64Url(salt);

        registerStage = "database_insert";
        registerStage = "database_insert";
        const result = await env.HORUS_USERS.prepare(
          "INSERT INTO users (id, first_name, last_name, phone, email, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(userId, firstName, lastName, phone || null, email, passwordHash, saltEncoded).run();

        if (!result.success || result.meta?.changes !== 1) {
          const errorCode = "AUTH_REGISTER_DATABASE_INSERT_NO_CHANGE";
          console.error("[HorusAuth] Registration insert returned no change", {
            stage: registerStage,
            errorCode,
            changes: result.meta?.changes ?? null
          });
          return json({
            ok: false,
            error: "تعذر حفظ الحساب في قاعدة البيانات. (رمز: " + errorCode + ")",
            errorCode
          }, 500);
        }

        const session = await createSession(env, userId);
        return json({
          ok: true,
          message: "تم إنشاء حساب Horus بنجاح.",
          sessionToken: session.token,
          expiresAt: session.expiresAt,
          user: { id: userId, firstName, lastName, email }
        }, 201);
      } catch (error) {
        const message = String(error && error.message || "");
        if (message.includes("UNIQUE constraint failed") || message.includes("users.email")) {
          return json({ ok: false, error: "هذا البريد مستخدم بالفعل. اختر اسمًا آخر." }, 409);
        }
        const errorCode = "AUTH_REGISTER_" + registerStage.toUpperCase();
        console.error("[HorusAuth] Registration failed", {
          stage: registerStage,
          errorName: String(error && error.name || "Error"),
          errorMessage: message.slice(0, 300),
          errorCode
        });
        return json({
          ok: false,
          error: "حدث خطأ أثناء إنشاء الحساب. حاول مرة أخرى. (رمز: " + errorCode + ")",
          errorCode
        }, 503);
      }
    }

    if (url.pathname === "/v1/auth/login" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const body = await readJson(request);
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        if (!/^[a-z0-9](?:[a-z0-9._-]{1,22}[a-z0-9])@horus\.com$/.test(email) ||
            email.includes("..") || email.includes(".-") || email.includes("-." ) ||
            !password || password.length > 128) {
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const user = await env.HORUS_USERS.prepare(
          "SELECT id, first_name, last_name, phone, email, password_hash, password_salt FROM users WHERE email = ? COLLATE NOCASE LIMIT 1"
        ).bind(email).first();

        if (!user) {
          // Perform a password hash even for unknown addresses to reduce timing-based account discovery.
          const dummySalt = new Uint8Array(16);
          await hashPassword(password, dummySalt);
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const saltText = String(user.password_salt || "").replace(/-/g, "+").replace(/_/g, "/");
        const saltBytes = Uint8Array.from(atob(saltText + "=".repeat((4 - saltText.length % 4) % 4)), c => c.charCodeAt(0));
        const submittedHash = await hashPassword(password, saltBytes);
        const expected = String(user.password_hash || "");
        let mismatch = submittedHash.length ^ expected.length;
        const maxLength = Math.max(submittedHash.length, expected.length);
        for (let i = 0; i < maxLength; i++) {
          mismatch |= (submittedHash.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
        }
        if (mismatch !== 0) {
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const session = await createSession(env, user.id);
        const profileImageData = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:profile-image:v1:" + user.id)
          : null;
        return json({
          ok: true,
          message: "تم تسجيل الدخول بنجاح.",
          sessionToken: session.token,
          expiresAt: session.expiresAt,
          user: {
            id: user.id,
            firstName: user.first_name,
            lastName: user.last_name,
            phone: user.phone || "",
            email: user.email,
            profileImageData
          }
        });
      } catch (error) {
        console.error("[HorusAuth] Login failed", {
          errorName: String(error && error.name || "Error"),
          errorMessage: String(error && error.message || "").slice(0, 200)
        });
        return json({ ok: false, error: "تعذر تسجيل الدخول الآن. تحقق من اتصالك وحاول مجددًا." }, 503);
      }
    }

    if (url.pathname === "/v1/profile/image" && request.method === "POST") {
      if (!env.HORUS_USERS || !env.HORUS_MAPS_CONFIG) {
        return json({ ok: false, error: "خدمة حفظ الصور غير متاحة حاليًا." }, 503);
      }
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const raw = await request.text();
        if (raw.length > 400000) return json({ ok: false, error: "الصورة كبيرة جدًا. اختر صورة أصغر." }, 413);
        const body = JSON.parse(raw);
        const imageBase64 = String(body.imageBase64 || "");
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64) || imageBase64.length < 100) {
          return json({ ok: false, error: "ملف الصورة غير صالح." }, 400);
        }
        await env.HORUS_MAPS_CONFIG.put(
          "horus:profile-image:v1:" + user.id,
          "data:image/jpeg;base64," + imageBase64
        );
        return json({ ok: true, message: "تم حفظ صورة الحساب." });
      } catch (error) {
        console.error("[HorusProfile] Image upload failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر حفظ صورة الملف الشخصي الآن." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/me" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const profileImageData = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:profile-image:v1:" + user.id)
          : null;
        return json({ ok: true, user: {
          id: user.id, firstName: user.first_name, lastName: user.last_name,
          phone: user.phone || "", email: user.email, profileImageData
        }});
      } catch (error) {
        console.error("[HorusAuth] Session lookup failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر التحقق من الجلسة الآن." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/logout" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const authorization = request.headers.get("Authorization") || "";
        const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
        if (!match) return json({ ok: true, message: "تم تسجيل الخروج." });
        const tokenHash = await sha256Base64Url(match[1]);
        await env.HORUS_USERS.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        return json({ ok: true, message: "تم تسجيل الخروج." });
      } catch (error) {
        console.error("[HorusAuth] Logout failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر تسجيل الخروج من الخادم." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/delete-account" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const body = await readJson(request);
        const password = String(body.password || "");
        if (!password || password.length > 128) {
          return json({ ok: false, error: "أدخل كلمة المرور لتأكيد حذف الحساب." }, 400);
        }
        const saltText = String(user.password_salt || "").replace(/-/g, "+").replace(/_/g, "/");
        const saltBytes = Uint8Array.from(atob(saltText + "=".repeat((4 - saltText.length % 4) % 4)), c => c.charCodeAt(0));
        const submittedHash = await hashPassword(password, saltBytes);
        const expected = String(user.password_hash || "");
        let mismatch = submittedHash.length ^ expected.length;
        const maxLength = Math.max(submittedHash.length, expected.length);
        for (let i = 0; i < maxLength; i++) {
          mismatch |= (submittedHash.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
        }
        if (mismatch !== 0) return json({ ok: false, error: "كلمة المرور غير صحيحة. لم يتم حذف الحساب." }, 401);
        await env.HORUS_USERS.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
        // Verify persisted state rather than relying on the D1 changes counter.
        const remainingUser = await env.HORUS_USERS.prepare(
          "SELECT id FROM users WHERE id = ? LIMIT 1"
        ).bind(user.id).first();
        if (remainingUser) {
          return json({ ok: false, error: "تعذر حذف الحساب. لم يتم تأكيد الحذف." }, 500);
        }
        if (env.HORUS_MAPS_CONFIG) {
          try {
            await env.HORUS_MAPS_CONFIG.delete("horus:profile-image:v1:" + user.id);
          } catch (imageCleanupError) {
            console.error("[HorusProfile] Deleted account but profile image cleanup failed", String(imageCleanupError && imageCleanupError.message || "").slice(0, 160));
          }
        }
        return json({ ok: true, message: "تم حذف الحساب نهائيًا." });
      } catch (error) {
        console.error("[HorusAuth] Account deletion failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر حذف الحساب الآن." }, 503);
      }
    }


    // Developer platform: account-scoped projects, one-time API-key issuance and usage metering.
    if (url.pathname === "/v1/developer/plans" && request.method === "GET") {
      return json({ ok: true, currency: "USD", billingPeriod: "monthly", plans: DEVELOPER_PLANS });
    }

    if (url.pathname.startsWith("/v1/developer/") && url.pathname !== "/v1/developer/ping") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "قاعدة بيانات الحسابات غير متاحة." }, 503);
      const user = await getAuthenticatedUser(request, env);
      if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
      const db = env.HORUS_USERS;

      if (url.pathname === "/v1/developer/overview" && request.method === "GET") {
        try {
          const activePlan = await getActiveDeveloperPlan(db, user.id);
          const planId = activePlan.planId;
          const requestLimit = activePlan.requestLimit;
          const projectLimit = activePlan.projectLimit;
          const projectCount = await db.prepare(
            "SELECT COUNT(*) AS count FROM developer_projects WHERE user_id = ?"
          ).bind(user.id).first();
          const keyCount = await db.prepare(
            "SELECT COUNT(*) AS count FROM developer_api_keys WHERE user_id = ? AND revoked_at IS NULL"
          ).bind(user.id).first();
          const usage = await db.prepare(
            "SELECT COALESCE(SUM(request_count), 0) AS count FROM developer_usage_daily WHERE user_id = ? AND usage_date >= date('now', 'start of month')"
          ).bind(user.id).first();
          return json({
            ok: true,
            planId,
            planName: planId.toUpperCase(),
            requestLimit,
            projectLimit,
            apiKeyLimit: activePlan.apiKeyLimit,
            projects: Number(projectCount?.count || 0),
            activeKeys: Number(keyCount?.count || 0),
            requestsUsed: Number(usage?.count || 0)
          });
        } catch (error) {
          console.error("[HorusDeveloper] Overview unavailable", String(error?.message || error).slice(0, 180));
          return json({ ok: false, code: "DEVELOPER_SCHEMA_NOT_READY", error: "منصة المطورين تحتاج إلى تطبيق تحديث قاعدة البيانات أولًا." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/projects" && request.method === "GET") {
        try {
          const result = await db.prepare(
            "SELECT project_id, name, domain, created_at FROM developer_projects WHERE user_id = ? ORDER BY created_at DESC"
          ).bind(user.id).all();
          return json({ ok: true, projects: (result.results || []).map(row => ({
            projectId: row.project_id, name: row.name, domain: row.domain, createdAt: row.created_at
          })) });
        } catch (error) {
          console.error("[HorusDeveloper] Projects unavailable", String(error?.message || error).slice(0, 180));
          return json({ ok: false, code: "DEVELOPER_SCHEMA_NOT_READY", error: "قاعدة بيانات المطورين لم تُجهّز بعد." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/projects" && request.method === "POST") {
        try {
          const body = await readJson(request);
          const name = String(body.name || "").trim();
          const domain = String(body.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
          if (name.length < 2 || name.length > 60 || !/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,58}[a-zA-Z0-9]$/.test(name)) {
            return json({ ok: false, error: "اسم المشروع غير صالح." }, 400);
          }
          if (domain.length > 253 || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
            return json({ ok: false, error: "أدخل نطاقًا صحيحًا مثل example.com." }, 400);
          }
          const activePlan = await getActiveDeveloperPlan(db, user.id);
          const projectLimit = activePlan.projectLimit;
          const projectId = crypto.randomUUID();
          const result = await db.prepare(
            "INSERT INTO developer_projects (project_id, user_id, name, domain) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM developer_projects WHERE user_id = ?) < ?"
          ).bind(projectId, user.id, name, domain, user.id, projectLimit).run();
          if (!result.success || Number(result.meta?.changes || 0) !== 1) {
            return json({ ok: false, error: "وصلت إلى الحد الأقصى لمشاريع خطتك الحالية." }, 409);
          }
          return json({ ok: true, project: { projectId, name, domain } }, 201);
        } catch (error) {
          const message = String(error?.message || "");
          if (message.includes("UNIQUE constraint failed")) return json({ ok: false, error: "يوجد مشروع بنفس الاسم أو النطاق بالفعل." }, 409);
          console.error("[HorusDeveloper] Project creation failed", message.slice(0, 180));
          return json({ ok: false, error: "تعذر إنشاء المشروع الآن." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/keys" && request.method === "GET") {
        try {
          const projectId = String(url.searchParams.get("projectId") || "");
          const result = await db.prepare(
            "SELECT key_id, project_id, name, key_prefix, created_at, last_used_at FROM developer_api_keys WHERE user_id = ? AND revoked_at IS NULL AND (? = '' OR project_id = ?) ORDER BY created_at DESC"
          ).bind(user.id, projectId, projectId).all();
          return json({ ok: true, keys: (result.results || []).map(row => ({
            keyId: row.key_id, projectId: row.project_id, name: row.name,
            prefix: row.key_prefix, createdAt: row.created_at, lastUsedAt: row.last_used_at
          })) });
        } catch (error) {
          console.error("[HorusDeveloper] Keys unavailable", String(error?.message || error).slice(0, 180));
          return json({ ok: false, code: "DEVELOPER_SCHEMA_NOT_READY", error: "قاعدة بيانات مفاتيح API لم تُجهّز بعد." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/keys" && request.method === "POST") {
        try {
          const body = await readJson(request);
          const projectId = String(body.projectId || "");
          const name = String(body.name || "Default key").trim().slice(0, 60);
          if (!projectId || !name) return json({ ok: false, error: "بيانات المفتاح غير مكتملة." }, 400);
          const project = await db.prepare(
            "SELECT project_id FROM developer_projects WHERE project_id = ? AND user_id = ? LIMIT 1"
          ).bind(projectId, user.id).first();
          if (!project) return json({ ok: false, error: "المشروع غير موجود في حسابك." }, 404);
          const activePlan = await getActiveDeveloperPlan(db, user.id);
          const keyCount = await db.prepare(
            "SELECT COUNT(*) AS count FROM developer_api_keys WHERE user_id = ? AND revoked_at IS NULL"
          ).bind(user.id).first();
          if (Number(keyCount?.count || 0) >= activePlan.apiKeyLimit) {
            return json({ ok: false, error: "وصلت إلى الحد الأقصى لمفاتيح API في خطتك الحالية.", planLimit: activePlan.apiKeyLimit }, 409);
          }
          const apiKey = "hr_live_" + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
          const keyHash = await sha256Base64Url(apiKey);
          const keyId = crypto.randomUUID();
          await db.prepare(
            "INSERT INTO developer_api_keys (key_id, project_id, user_id, name, key_prefix, key_hash) VALUES (?, ?, ?, ?, ?, ?)"
          ).bind(keyId, projectId, user.id, name, apiKey.slice(0, 16), keyHash).run();
          return json({ ok: true, keyId, apiKey, prefix: apiKey.slice(0, 16), warning: "احفظ المفتاح الآن؛ لن يظهر كاملًا مرة أخرى." }, 201);
        } catch (error) {
          console.error("[HorusDeveloper] Key creation failed", String(error?.message || error).slice(0, 180));
          return json({ ok: false, error: "تعذر إنشاء مفتاح API الآن." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/keys/revoke" && request.method === "POST") {
        try {
          const body = await readJson(request);
          const keyId = String(body.keyId || "");
          if (!keyId) return json({ ok: false, error: "معرّف المفتاح مطلوب." }, 400);
          const result = await db.prepare(
            "UPDATE developer_api_keys SET revoked_at = ? WHERE key_id = ? AND user_id = ? AND revoked_at IS NULL"
          ).bind(new Date().toISOString(), keyId, user.id).run();
          if (Number(result.meta?.changes || 0) !== 1) return json({ ok: false, error: "المفتاح غير موجود أو تم إلغاؤه بالفعل." }, 404);
          return json({ ok: true });
        } catch (error) {
          console.error("[HorusDeveloper] Key revocation failed", String(error?.message || error).slice(0, 180));
          return json({ ok: false, error: "تعذر إلغاء المفتاح الآن." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/usage" && request.method === "GET") {
        try {
          const usage = await db.prepare(
            "SELECT COALESCE(SUM(request_count), 0) AS count FROM developer_usage_daily WHERE user_id = ? AND usage_date >= date('now', 'start of month')"
          ).bind(user.id).first();
          return json({ ok: true, requestsUsed: Number(usage?.count || 0), period: "current_month" });
        } catch (error) {
          console.error("[HorusDeveloper] Usage unavailable", String(error?.message || error).slice(0, 180));
          return json({ ok: false, code: "DEVELOPER_SCHEMA_NOT_READY", error: "إحصائيات الاستخدام غير متاحة قبل تجهيز قاعدة البيانات." }, 503);
        }
      }

      if (url.pathname === "/v1/developer/subscribe" && request.method === "POST") {
        return json({
          ok: false,
          code: "PAYMENT_CHECKOUT_NOT_READY",
          error: "الاشتراكات المدفوعة ستُفتح بعد تجهيز عناوين إيداع منفصلة لكل فاتورة واختبار مطابقة التحويلات. لن نطلب منك إرسال الأموال إلى عنوان مشترك."
        }, 503);
      }
    }

    // A small authenticated endpoint to verify API keys and meter requests.
    if (url.pathname === "/v1/developer/ping" && request.method === "GET") {
      try {
        if (!env.HORUS_USERS) return json({ ok: false, error: "Developer API database unavailable" }, 503);
        const rawKey = String(request.headers.get("X-Horus-API-Key") || "");
        if (!/^hr_live_[A-Za-z0-9_-]{40,60}$/.test(rawKey)) {
          return json({ ok: false, error: "مفتاح API غير صالح." }, 401);
        }
        const keyHash = await sha256Base64Url(rawKey);
        const key = await env.HORUS_USERS.prepare(
          "SELECT key_id, user_id, project_id FROM developer_api_keys WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1"
        ).bind(keyHash).first();
        if (!key) return json({ ok: false, error: "مفتاح API غير صالح أو تم إلغاؤه." }, 401);
        const activePlan = await getActiveDeveloperPlan(env.HORUS_USERS, key.user_id);
        const monthUsage = await env.HORUS_USERS.prepare(
          "SELECT COALESCE(SUM(request_count), 0) AS count FROM developer_usage_daily WHERE user_id = ? AND usage_date >= date('now', 'start of month')"
        ).bind(key.user_id).first();
        const used = Number(monthUsage?.count || 0);
        if (used >= activePlan.requestLimit) {
          return json({ ok: false, code: "MONTHLY_QUOTA_EXCEEDED", error: "تم استهلاك حصة الطلبات الشهرية في خطتك.", requestsUsed: used, requestLimit: activePlan.requestLimit, upgradeAvailable: true }, 429);
        }
        const today = new Date().toISOString().slice(0, 10);
        const now = new Date().toISOString();
        const metering = await env.HORUS_USERS.batch([
          env.HORUS_USERS.prepare(
            "UPDATE developer_api_keys SET last_used_at = ? WHERE key_id = ? AND revoked_at IS NULL"
          ).bind(now, key.key_id),
          env.HORUS_USERS.prepare(
            "INSERT INTO developer_usage_daily (user_id, project_id, service, usage_date, request_count) SELECT ?, ?, 'developer_ping', ?, 1 WHERE (SELECT COALESCE(SUM(request_count), 0) FROM developer_usage_daily WHERE user_id = ? AND usage_date >= date('now', 'start of month')) < ? ON CONFLICT(user_id, project_id, service, usage_date) DO UPDATE SET request_count = request_count + 1 WHERE (SELECT COALESCE(SUM(request_count), 0) FROM developer_usage_daily WHERE user_id = ? AND usage_date >= date('now', 'start of month')) < ?"
          ).bind(key.user_id, key.project_id, today, key.user_id, activePlan.requestLimit, key.user_id, activePlan.requestLimit)
        ]);
        if (Number(metering?.[1]?.meta?.changes || 0) !== 1) {
          return json({ ok: false, code: "MONTHLY_QUOTA_EXCEEDED", error: "تم استهلاك حصة الطلبات الشهرية في خطتك.", requestLimit: activePlan.requestLimit, upgradeAvailable: true }, 429);
        }
        return json({ ok: true, service: "horus-developer-api", message: "API key verified", requestId: crypto.randomUUID() });
      } catch (error) {
        console.error("[HorusDeveloper] API key verification failed", String(error?.message || error).slice(0, 180));
        return json({ ok: false, error: "Developer API unavailable." }, 503);
      }
    }

    if (request.method !== "GET" && request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed" }, 405, { Allow: "GET, POST, OPTIONS" });
    }

    return json({ ok: false, error: "Not found" }, 404);
  }
};
