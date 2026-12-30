// Run with: node --test tests/contact.test.mjs
// All email delivery and Turnstile verification are mocked.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import worker from "../worker/index.js";

const load = (p) => fs.readFile(new URL("../" + p, import.meta.url), "utf8");
const config = JSON.parse(await load("wrangler.jsonc"));
const staging = JSON.parse(await load("wrangler.staging.jsonc"));
const originalFetch = globalThis.fetch;
const originalError = console.error;
let sent, verified, env, tokenValid, verificationHost, emailFails, verificationDown;

beforeEach(() => {
  sent = [];
  verified = [];
  tokenValid = true;
  verificationHost = null;
  emailFails = false;
  verificationDown = false;
  env = {
    ...config.vars,
    TURNSTILE_SECRET: "test-only-secret",
    EMAIL: {
      async send(message) {
        if (emailFails) throw Object.assign(new Error("send failed"), { code: "E_TEST" });
        sent.push(message);
        return { messageId: "test-message" };
      },
    },
    ASSETS: {
      async fetch(request) {
        return new Response("asset:" + new URL(request.url).pathname);
      },
    },
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    assert.equal(options.method, "POST");
    const params = new URLSearchParams(options.body);
    verified.push(Object.fromEntries(params));
    if (verificationDown) throw new Error("unavailable");
    return Response.json({ success: tokenValid, hostname: verificationHost || currentHost });
  };
  console.error = () => {};
});

let currentHost = "chualienhoa.org";

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
});

function fields(overrides = {}) {
  return {
    _back: "/lien-he/",
    website_url: "",
    name: "Nguyễn Thị Hoa",
    email: "hoa@example.com",
    phone: "507-555-0100",
    message: "Xin chào chùa.\nTôi muốn hỏi về thời khóa tu.",
    "cf-turnstile-response": "valid-token",
    ...overrides,
  };
}

async function submit(data = fields(), options = {}) {
  const site = options.site || "https://chualienhoa.org";
  currentHost = new URL(site).hostname;
  const headers = { Accept: options.json ? "application/json" : "text/html" };
  if (options.origin !== null) headers.Origin = options.origin || site;
  if (options.referer) headers.Referer = options.referer;
  let body;
  if (options.body !== undefined) {
    body = options.body;
    if (options.contentType) headers["Content-Type"] = options.contentType;
  } else if (data instanceof FormData) {
    body = data;
  } else if (options.multipart) {
    body = new FormData();
    for (const [k, v] of Object.entries(data)) body.append(k, v);
  } else {
    body = new URLSearchParams(data);
  }
  const method = options.method || "POST";
  const response = await worker.fetch(new Request(site + (options.path || "/api/contact"), {
    method, headers, ...(method === "GET" ? {} : { body }),
  }), env);
  return {
    status: response.status,
    location: response.headers.get("Location"),
    body: await response.text(),
  };
}

test("successful submission sends a Vietnamese email and redirects back", async () => {
  const r = await submit();
  assert.equal(r.status, 303);
  assert.equal(r.location, "/lien-he/?sent=1");
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.deepEqual(m.from, { name: "Chùa Liên Hoa Website", email: "leads@chualienhoa.org" });
  assert.equal(m.to, "info@chualienhoa.org");
  assert.equal(m.replyTo, "hoa@example.com");
  assert.equal(m.cc, undefined);
  assert.equal(m.bcc, undefined);
  assert.match(m.subject, /Liên hệ Chùa Liên Hoa/);
  assert.match(m.subject, /Nguyễn Thị Hoa/);
  for (const line of [
    "Họ và tên: Nguyễn Thị Hoa",
    "Email: hoa@example.com",
    "Số điện thoại: 507-555-0100",
    "Nội dung tin nhắn: Xin chào chùa.\nTôi muốn hỏi về thời khóa tu.",
    "Trang: https://chualienhoa.org/lien-he/",
  ]) assert.ok(m.text.includes(line), line);
  assert.ok(!m.text.includes("valid-token"));
  assert.equal(verified.length, 1);
  assert.equal(verified[0].secret, "test-only-secret");
  assert.equal(verified[0].response, "valid-token");
});

test("optional phone, multipart posts and comma-separated recipients", async () => {
  env.LEAD_TO = "one@example.com, two@example.com";
  const r = await submit(fields({ phone: "" }), { multipart: true, json: true });
  assert.equal(r.status, 200);
  assert.deepEqual(sent[0].to, ["one@example.com", "two@example.com"]);
  assert.ok(sent[0].text.includes("Số điện thoại: (không cung cấp)"));
});

test("missing required fields are rejected before Turnstile", async () => {
  for (const key of ["name", "email", "message"]) {
    const r = await submit(fields({ [key]: "   " }), { json: true });
    assert.equal(r.status, 400, key);
    assert.equal(JSON.parse(r.body).error, "Xin vui lòng điền đầy đủ các mục bắt buộc.");
  }
  const normal = await submit(fields({ name: "" }));
  assert.equal(normal.status, 303);
  assert.equal(normal.location, "/lien-he/?sent=0");
  assert.equal(sent.length, 0);
  assert.equal(verified.length, 0);
});

test("invalid email and oversized fields are rejected", async () => {
  for (const email of ["bad", "a@example.com\r\nBcc: b@example.com", "a<b@example.com"]) {
    assert.equal((await submit(fields({ email }), { json: true })).status, 400);
  }
  for (const [key, max] of [["name", 100], ["phone", 40], ["message", 5000]]) {
    assert.equal((await submit(fields({ [key]: "a".repeat(max + 1) }), { json: true })).status, 400);
  }
  assert.equal(sent.length, 0);
  const full = await submit(fields({ message: "ệ".repeat(5000) }));
  assert.equal(full.location, "/lien-he/?sent=1");
});

test("bad or missing Turnstile token is rejected", async () => {
  tokenValid = false;
  let r = await submit(fields({ "cf-turnstile-response": "bad" }));
  assert.equal(r.location, "/lien-he/?sent=0");
  r = await submit(fields({ "cf-turnstile-response": "" }), { json: true });
  assert.equal(r.status, 400);
  tokenValid = true;
  verificationHost = "other.example";
  r = await submit(fields(), { json: true });
  assert.equal(r.status, 400);
  assert.equal(sent.length, 0);
});

test("honeypot submissions are silently dropped", async () => {
  for (const key of ["website_url", "fx_hp"]) {
    const r = await submit(fields({ [key]: "spam", name: "" }));
    assert.equal(r.status, 303);
    assert.equal(r.location, "/lien-he/?sent=1");
  }
  assert.equal(sent.length, 0);
  assert.equal(verified.length, 0);
});

test("foreign, null and missing origins are rejected", async () => {
  for (const origin of ["https://evil.example", "null", null, "https://www.chualienhoa.org"]) {
    const r = await submit(fields({ website_url: "spam" }), { origin });
    assert.equal(r.status, 403, String(origin));
  }
  const foreign = await submit(fields(), { site: "https://evil.example" });
  assert.equal(foreign.status, 403);
  assert.equal(sent.length, 0);
  const ok = await submit(fields(), { origin: null, referer: "https://chualienhoa.org/lien-he/" });
  assert.equal(ok.location, "/lien-he/?sent=1");
  assert.equal(sent.length, 1);
});

test("apex, www and staging origins are accepted", async () => {
  for (const site of [
    "https://chualienhoa.org",
    "https://www.chualienhoa.org",
    "https://chualienhoa-org-staging.sharegiver.workers.dev",
  ]) {
    const r = await submit(fields(), { site });
    assert.equal(r.location, "/lien-he/?sent=1", site);
  }
  assert.equal(sent.length, 3);
});

test("redirects stay on the contact page and email HTML is escaped", async () => {
  const r = await submit(fields({ _back: "https://evil.example/", name: "Hoa\r\nBcc: x", message: "<script>alert(1)<\/script>" }));
  assert.equal(r.location, "/lien-he/?sent=1");
  assert.ok(!/[\r\n]/.test(sent[0].subject));
  assert.ok(!sent[0].html.includes("<script>"));
  assert.ok(sent[0].html.includes("&lt;script&gt;"));
});

test("service failures return the Vietnamese failure state", async () => {
  emailFails = true;
  assert.equal((await submit()).location, "/lien-he/?sent=0");
  assert.equal((await submit(fields(), { json: true })).status, 502);
  emailFails = false;
  verificationDown = true;
  assert.equal((await submit(fields(), { json: true })).status, 503);
  verificationDown = false;
  delete env.TURNSTILE_SECRET;
  assert.equal((await submit(fields(), { json: true })).status, 503);
  env.TURNSTILE_SECRET = "test-only-secret";
  delete env.LEAD_TO;
  assert.equal((await submit(fields(), { json: true })).status, 503);
  assert.equal(sent.length, 0);
});

test("unsupported, malformed and oversized requests are rejected", async () => {
  assert.equal((await submit(fields(), { method: "GET" })).status, 405);
  assert.equal((await submit(fields(), { json: true, body: "{}", contentType: "application/json" })).status, 415);
  assert.equal((await submit(fields(), { json: true, body: "x", contentType: "multipart/form-data; boundary=abc" })).status, 400);
  assert.equal((await submit(fields({ message: "a".repeat(70000) }), { json: true })).status, 413);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields())) fd.append(k, v);
  fd.append("file", new Blob(["x"]), "x.txt");
  assert.equal((await submit(fd, { json: true })).status, 400);
  assert.equal(sent.length, 0);
});

test("other paths are served as static assets", async () => {
  for (const path of ["/", "/lien-he/?sent=1", "/author/AdminPhong/"]) {
    const r = await worker.fetch(new Request("https://chualienhoa.org" + path), env);
    assert.equal(await r.text(), "asset:" + new URL("https://chualienhoa.org" + path).pathname);
  }
});

test("contact page posts to /api/contact and keeps every field and its language", async () => {
  const html = await load("lien-he/index.html");
  assert.match(html, /<html lang="vi">/);
  const forms = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/g) || [];
  assert.equal(forms.length, 1);
  assert.match(forms[0], /<form class="clh-form" action="\/api\/contact" method="post" novalidate>/);
  const names = [...forms[0].matchAll(/<(?:input|textarea|select)\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ["_back", "website_url", "name", "email", "phone", "message"]);
  for (const id of ["name", "email", "message"]) {
    assert.match(forms[0], new RegExp('id="clh-' + id + '"[^>]*\\brequired'));
  }
  for (const label of ["Họ và tên", "Email", "Số điện thoại", "Nội dung tin nhắn", "Gửi tin nhắn"]) {
    assert.ok(forms[0].includes(label), label);
  }
  assert.ok(forms[0].includes('name="_back" value="/lien-he/"'));
  assert.ok(forms[0].includes('data-sitekey="0x4AAAAAAGnvZdx7w4FenoMk"'));
  for (const page of ["index.html", "author/AdminPhong/index.html", "sample-page/index.html"]) {
    const other = await load(page);
    for (const form of other.match(/<form\b[^>]*>/g) || []) {
      assert.match(form, /role="search" method="get"/, page);
    }
  }
});

test("existing page script shows Vietnamese success and failure messages", async () => {
  const script = await load("js/clh-forms.js");
  for (const [sentValue, expected] of [
    ["1", "Cảm ơn quý vị đã liên hệ. Tin nhắn của quý vị đã được gửi."],
    ["0", "Có lỗi khi gửi tin nhắn. Xin vui lòng thử lại sau hoặc gọi điện cho chùa."],
  ]) {
    let ready;
    const created = [];
    const element = () => {
      const e = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, appendChild() {}, addEventListener() {}, remove() {} };
      return e;
    };
    const document = {
      readyState: "loading",
      addEventListener(type, fn) { if (type === "DOMContentLoaded") ready = fn; },
      createElement() { const e = element(); created.push(e); return e; },
      querySelector() { return null; },
      body: element(),
    };
    vm.runInNewContext(script, { document, window: { addEventListener() {} }, location: { search: "?sent=" + sentValue } });
    ready();
    assert.equal(created[0].textContent, expected);
  }
});

test("deployment configuration keeps production private and assets internal", async () => {
  assert.equal(config.name, "chualienhoa-org");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(staging.name, "chualienhoa-org-staging");
  for (const c of [config, staging]) {
    assert.equal(c.main, "worker/index.js");
    assert.equal(c.keep_vars, true);
    assert.equal(c.vars.LEAD_TO, "info@chualienhoa.org");
    assert.deepEqual(c.send_email, [{ name: "EMAIL" }]);
    assert.equal(c.assets.binding, "ASSETS");
    assert.deepEqual(c.assets.run_worker_first, ["/api/contact"]);
  }
  const ignored = (await load(".assetsignore")).split(/\r?\n/);
  for (const p of ["worker", "tests", "wrangler.jsonc", "wrangler.staging.jsonc", ".github", "*.php"]) {
    assert.ok(ignored.includes(p), p);
  }
});
