/* Contact form (Vietnamese): validation, honeypot clearing, "Sending…" state and the ?sent=1/0 result message.
   The forms (form.clh-form) post to https://forms.chualienhoa.org/send.php (handler on node2). */
(function () {
  var T = {
    ok: 'Cảm ơn quý vị đã liên hệ. Tin nhắn của quý vị đã được gửi.',
    err: 'Có lỗi khi gửi tin nhắn. Xin vui lòng thử lại sau hoặc gọi điện cho chùa.',
    req: 'Xin vui lòng điền đầy đủ các mục bắt buộc.',
    mail: 'Xin vui lòng điền đầy đủ các mục bắt buộc và nhập địa chỉ email hợp lệ.',
    wait: 'Xin vui lòng đợi giây lát để hoàn tất bước kiểm tra bảo mật, rồi bấm gửi lại.',
    sending: 'Đang gửi\u2026', close: 'Đóng'
  };

  function btnOf(form) { return form.querySelector('button[type="submit"]'); }
  function say(form, text, kind) {
    var o = form.querySelector('.clh-response');
    if (!o) { o = document.createElement('div'); o.setAttribute('role', 'status'); form.appendChild(o); }
    o.className = 'clh-response ' + (kind === 'ok' ? 'clh-ok' : 'clh-err');
    o.textContent = text;
    o.hidden = false;
  }
  function banner(text, kind) {
    var b = document.createElement('div');
    b.className = 'clh-banner ' + (kind === 'ok' ? 'clh-ok' : 'clh-err');
    b.setAttribute('role', 'status');
    b.textContent = text;
    var x = document.createElement('button'); x.type = 'button'; x.setAttribute('aria-label', T.close); x.textContent = '\u00d7';
    x.onclick = function () { b.remove(); };
    b.appendChild(x);
    document.body.appendChild(b);
  }

  /* Validation on submit (capture phase). */
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.classList || !form.classList.contains('clh-form')) { return; }
    var bad = null, badEmail = false;
    Array.prototype.forEach.call(form.querySelectorAll('input[required], textarea[required]'), function (el) {
      var ok;
      if (el.type === 'checkbox') { ok = el.checked; }
      else {
        var v = (el.value || '').trim(); ok = v !== '';
        if (ok && el.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { ok = false; badEmail = true; }
      }
      el.setAttribute('aria-invalid', ok ? 'false' : 'true');
      if (!ok && !bad) { bad = el; }
    });
    if (bad) {
      e.preventDefault(); e.stopImmediatePropagation();
      say(form, badEmail ? T.mail : T.req, 'err');
      bad.focus();
      return;
    }
    var token = form.querySelector('[name="cf-turnstile-response"]');
    if (form.querySelector('.cf-turnstile') && (!token || !token.value)) {
      e.preventDefault(); e.stopImmediatePropagation();
      say(form, T.wait, 'err');
      return;
    }
    /* A real visitor pressed send: clear the hidden spam-trap in case autofill filled it. */
    if (form.elements.website_url) { form.elements.website_url.value = ''; }
    var btn = btnOf(form);
    if (btn) { btn.setAttribute('data-label', btn.textContent); btn.disabled = true; btn.textContent = T.sending; }
  }, true);

  /* Clear a field's error state as soon as the visitor types into it or changes it. */
  function clearInvalid(e) {
    var el = e.target;
    if (el && el.closest && el.closest('form.clh-form') && el.getAttribute('aria-invalid') === 'true') { el.setAttribute('aria-invalid', 'false'); }
  }
  document.addEventListener('input', clearInvalid, true);
  document.addEventListener('change', clearInvalid, true);

  /* Back/forward cache: re-enable the button when the page is shown again. */
  window.addEventListener('pageshow', function () {
    Array.prototype.forEach.call(document.querySelectorAll('form.clh-form'), function (f) {
      var btn = btnOf(f);
      if (btn && btn.disabled) { btn.disabled = false; btn.textContent = btn.getAttribute('data-label') || btn.textContent; }
    });
  });

  function onReady() {
    var m = location.search.match(/[?&]sent=(\d)/);
    if (!m) { return; }
    var ok = m[1] === '1', text = ok ? T.ok : T.err;
    banner(text, ok ? 'ok' : 'err');
    var f = document.querySelector('form.clh-form');
    if (f) { say(f, text, ok ? 'ok' : 'err'); }
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', onReady); } else { onReady(); }
})();
