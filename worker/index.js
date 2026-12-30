// Same-origin handler for the Vietnamese contact form on /lien-he/.
// The form posts here as a normal browser form; static assets are served by Cloudflare directly.
const TEXT_LIMIT = 64 * 1024;
const TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const ALLOWED_ORIGINS = new Set([
  "https://chualienhoa.org",
  "https://www.chualienhoa.org",
  "https://chualienhoa-org-staging.sharegiver.workers.dev",
]);

const FIELDS = [
  ["name", "Họ và tên", 100, true],
  ["email", "Email", 200, true],
  ["phone", "Số điện thoại", 40, false],
  ["message", "Nội dung tin nhắn", 5000, true],
];

const KNOWN_FIELDS = new Set([
  "_back", "_return", "website_url", "fx_hp", "cf-turnstile-response",
  ...FIELDS.map(([key]) => key),
]);

const BACK = "/lien-he/";
const GENERIC_ERROR = "Có lỗi khi gửi tin nhắn. Xin vui lòng thử lại sau hoặc gọi điện cho chùa.";
const REQUIRED_ERROR = "Xin vui lòng điền đầy đủ các mục bắt buộc.";
const EMAIL_ERROR = "Xin vui lòng điền đầy đủ các mục bắt buộc và nhập địa chỉ email hợp lệ.";

class FormError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validEmail(value) {
  if (typeof value !== "string" || value.length > 254) return false;
  // Cloudflare Email Sending accepts ASCII email addresses only.
  return /^[\x21-\x7e]+$/.test(value) &&
    /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$/.test(value);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function oneLine(value) {
  return String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

function allowedOrigin(request) {
  const url = new URL(request.url);
  let origin = request.headers.get("Origin");
  if (origin === null) {
    const referer = request.headers.get("Referer");
    if (!referer) return false;
    try { origin = new URL(referer).origin; } catch { return false; }
  }
  return origin === url.origin && ALLOWED_ORIGINS.has(origin);
}

function jsonResponse(status, data, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      ...headers,
    },
  });
}

async function readForm(request) {
  const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data") &&
      !contentType.startsWith("application/x-www-form-urlencoded")) {
    throw new FormError(415, GENERIC_ERROR);
  }
  const tooLarge = () => new FormError(413, "Tin nhắn quá dài. Xin vui lòng gửi tin nhắn ngắn hơn.");
  if (Number(request.headers.get("Content-Length") || 0) > TEXT_LIMIT) throw tooLarge();

  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > TEXT_LIMIT) {
          await reader.cancel();
          throw tooLarge();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let form;
  try {
    form = await new Response(body, { headers: { "Content-Type": request.headers.get("Content-Type") } }).formData();
  } catch {
    throw new FormError(400, GENERIC_ERROR);
  }
  let count = 0;
  for (const [key, value] of form) {
    if (++count > 30 || typeof value !== "string") throw new FormError(400, GENERIC_ERROR);
    if (KNOWN_FIELDS.has(key) && form.getAll(key).length > 1) throw new FormError(400, GENERIC_ERROR);
  }
  return form;
}

async function verifyTurnstile(request, env, form) {
  const token = form.get("cf-turnstile-response");
  const failure = "Bước kiểm tra bảo mật không thành công hoặc đã hết hạn. Xin vui lòng thử lại.";
  if (typeof token !== "string" || !token || token.length > 2048) {
    throw new FormError(400, failure);
  }
  if (!env.TURNSTILE_SECRET) {
    console.error("Contact form: TURNSTILE_SECRET is not configured.");
    throw new FormError(503, GENERIC_ERROR);
  }
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) body.set("remoteip", ip);
  let result;
  try {
    const response = await fetch(TURNSTILE_URL, { method: "POST", body });
    if (!response.ok) throw new Error("siteverify HTTP " + response.status);
    result = await response.json();
  } catch {
    console.error("Contact form: Turnstile verification service unavailable.");
    throw new FormError(503, GENERIC_ERROR);
  }
  if (!result || result.success !== true) throw new FormError(400, failure);
  const hostname = new URL(request.url).hostname;
  if (result.hostname && String(result.hostname).toLowerCase() !== hostname.toLowerCase()) {
    throw new FormError(400, failure);
  }
}

async function handleForm(request, env) {
  if (!allowedOrigin(request)) {
    return jsonResponse(403, { ok: false, error: "Chỉ chấp nhận tin nhắn được gửi từ trang web này." });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { ok: false, error: "Phương thức không được hỗ trợ." }, { Allow: "POST" });
  }

  const wantsJson = (request.headers.get("Accept") || "").includes("application/json");
  const finish = (ok, status = 200, error = GENERIC_ERROR) => {
    const redirect = BACK + (ok ? "?sent=1" : "?sent=0");
    if (!wantsJson) {
      return new Response(null, {
        status: 303,
        headers: { Location: redirect, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
      });
    }
    return ok ? jsonResponse(200, { ok: true, redirect }) : jsonResponse(status, { ok: false, error });
  };

  try {
    const form = await readForm(request);

    const trapped = ["website_url", "fx_hp"].some((key) => form.getAll(key).some((v) => v !== ""));
    if (trapped) return finish(true);

    const values = {};
    for (const [key, label, max, required] of FIELDS) {
      const raw = form.get(key) || "";
      const value = key === "message" ? raw.trim() : oneLine(raw);
      if (required && !value) throw new FormError(400, REQUIRED_ERROR);
      if (value.length > max) {
        throw new FormError(400, label + " không được vượt quá " + max + " ký tự.");
      }
      values[key] = value;
    }
    if (!validEmail(values.email)) throw new FormError(400, EMAIL_ERROR);

    await verifyTurnstile(request, env, form);

    const recipients = String(env.LEAD_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!env.EMAIL || !recipients.length || recipients.length > 50 || recipients.some((r) => !validEmail(r))) {
      console.error("Contact form: EMAIL binding or LEAD_TO is missing or invalid.");
      throw new FormError(503, GENERIC_ERROR);
    }

    const rows = FIELDS.map(([key, label]) => [label, values[key] || "(không cung cấp)"]);
    for (const [key, value] of form) {
      if (!KNOWN_FIELDS.has(key) && value.trim()) rows.push([oneLine(key).slice(0, 60), value.trim()]);
    }
    const time = new Intl.DateTimeFormat("vi-VN", {
      timeZone: "America/Chicago",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
    }).format(new Date());
    rows.push(["Trang", new URL(request.url).origin + BACK]);
    rows.push(["Thời gian (America/Chicago)", time]);

    const heading = "Tin nhắn mới từ biểu mẫu liên hệ chualienhoa.org";
    const text = heading + "\n\n" + rows.map(([label, value]) => label + ": " + value).join("\n");
    const html = "<h2>" + escapeHtml(heading) + '</h2><table cellpadding="6" cellspacing="0" style="border-collapse:collapse">' +
      rows.map(([label, value]) =>
        '<tr><th align="left" valign="top" style="border-bottom:1px solid #ddd">' + escapeHtml(label) +
        '</th><td valign="top" style="border-bottom:1px solid #ddd;white-space:pre-wrap">' +
        escapeHtml(value).replace(/\r\n|\r|\n/g, "<br>") + "</td></tr>"
      ).join("") + "</table>";

    try {
      await env.EMAIL.send({
        from: { name: "Chùa Liên Hoa Website", email: "leads@chualienhoa.org" },
        to: recipients.length === 1 ? recipients[0] : recipients,
        replyTo: values.email,
        subject: "Liên hệ Chùa Liên Hoa - tin nhắn mới từ " + oneLine(values.name),
        text,
        html,
      });
    } catch (e) {
      console.error("Contact form: email sending failed.", e && e.code ? String(e.code) : "unknown error");
      throw new FormError(502, GENERIC_ERROR);
    }
    return finish(true);
  } catch (e) {
    if (e instanceof FormError) return finish(false, e.status, e.message);
    console.error("Contact form: unexpected error.");
    return finish(false, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/contact") return handleForm(request, env);
    return env.ASSETS.fetch(request);
  },
};
