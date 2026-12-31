// BucketPress contact forms (ADR 009). Sends a form plugin's form to the site's
// Worker, or to the message receiver a form names. Loads its check and a token only after the visitor starts to use one.
(() => {
  'use strict';
  const TURNSTILE = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  let turnstileLoad = null;

  function loadTurnstile() {
    turnstileLoad ??= new Promise((resolve, reject) => {
      if (window.turnstile) { resolve(window.turnstile); return; }
      const script = document.createElement('script');
      script.src = TURNSTILE;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
      script.onerror = () => { turnstileLoad = null; script.remove(); reject(new Error('turnstile')); };
      document.head.append(script);
    });
    return turnstileLoad;
  }

  // The check that needs no other service (ADR 014): find a number that gives the token a
  // digest starting with enough zero bits. It takes a second or two, while the visitor writes.
  const BUILT_IN = 'built-in-check';
  async function solve(token) {
    const encoder = new TextEncoder();
    for (let number = 0; ; number += 64) {
      const tries = await Promise.all(Array.from({ length: 64 }, (_, at) => crypto.subtle.digest('SHA-256', encoder.encode(`${token}.${number + at}`))));
      const found = tries.findIndex((digest) => new DataView(digest).getUint16(0) < 2);
      if (found >= 0) return `puzzle.${number + found}`;
    }
  }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // Every named control the visitor can answer, as lists of strings.
  function answers(form, names) {
    const fields = {};
    for (const [name, value] of new FormData(form)) {
      if (names.has(name) && typeof value === 'string') (fields[name] ??= []).push(value);
    }
    return fields;
  }

  // HTML cannot require one of several checkboxes. The first of such a group is marked.
  function requireChoices(form, message) {
    for (const first of form.querySelectorAll('[data-bp-required]')) {
      const boxes = [...form.elements].filter((box) => box.type === 'checkbox' && box.name === first.name);
      first.setCustomValidity(boxes.some((box) => box.checked) ? '' : message);
    }
  }

  function prepare(form) {
    const { bpForm: key, bpPage: page, bpSiteKey: siteKey, bpEndpoint: endpoint = '' } = form.dataset;
    let names;
    let texts;
    try {
      names = new Set(JSON.parse(form.dataset.bpNames));
      texts = JSON.parse(form.dataset.bpTexts);
    } catch {
      return;
    }
    const holder = document.createElement('div');
    holder.className = 'bp-form-check';
    const status = document.createElement('p');
    status.className = 'bp-form-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const submit = form.querySelector('[type=submit], button:not([type])');
    // Not inside a paragraph the plugin put the button in.
    const place = submit?.closest('p, .wpforms-submit-container, .ff_submit_btn_wrapper, .forminator-row-last, .submit-container, .frm_submit') ?? submit;
    if (place) place.before(holder); else form.append(holder);
    form.append(status);

    let ready = null;
    let token = '';
    let turnstile = null;
    let widget;
    let solving = null;
    const builtIn = siteKey === BUILT_IN;
    const renew = async () => {
      const response = await post(`${endpoint}/_bp/form/token`, { form: key, page });
      if (!response.ok) throw new Error(String(response.status));
      token = (await response.json()).token;
      if (builtIn) {
        solving = solve(token);
        solving.catch(() => {});
      }
    };
    const start = () => {
      ready ??= Promise.all([renew(), builtIn ? null : loadTurnstile()]).then(([, api]) => {
        if (builtIn) return;
        turnstile = api;
        widget = turnstile.render(holder, { sitekey: siteKey, action: 'form' });
      }).catch((error) => { ready = null; throw error; });
      return ready;
    };
    form.addEventListener('change', () => { requireChoices(form, ''); });
    form.addEventListener('focusin', () => { start().catch(() => {}); });

    const send = async () => {
      if (form.getAttribute('aria-busy') === 'true') return;
      form.querySelectorAll('[data-bp-required-later]').forEach((control) => { control.required = true; });
      requireChoices(form, texts.choose ?? '');
      if (!form.reportValidity()) return;
      form.setAttribute('aria-busy', 'true');
      status.textContent = texts.sending;
      try {
        await start();
        const challenge = builtIn ? await solving : (turnstile.getResponse(widget) ?? '');
        if (challenge === '') {
          status.textContent = texts.check;
          return;
        }
        const response = await post(`${endpoint}/_bp/form`, {
          form: key,
          page,
          fields: answers(form, names),
          bp_hp: '',
          bp_token: token,
          'cf-turnstile-response': challenge,
        });
        if (response.status === 202) {
          const thanks = document.createElement('p');
          thanks.className = 'bp-form-status bp-form-sent';
          thanks.tabIndex = -1;
          thanks.textContent = texts.sent;
          form.replaceWith(thanks);
          // The focused button is gone, so move there; this also reads the message out.
          thanks.focus();
          return;
        }
        status.textContent = response.status === 429 ? texts.busy : (response.status === 400 ? texts.rejected : texts.failed);
        turnstile?.reset(widget);
        if (response.status === 400 || builtIn) await renew().catch(() => {});
      } catch {
        status.textContent = texts.failed;
      } finally {
        form.removeAttribute('aria-busy');
      }
    };
    // First in line, so the plugin's own script never sees the submission.
    window.addEventListener('submit', (event) => {
      if (event.target !== form) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      send();
    }, true);
  }

  document.querySelectorAll('form[data-bp-form]').forEach(prepare);
})();