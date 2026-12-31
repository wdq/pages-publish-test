// BucketPress comment form (ADR 008). Loads Turnstile and a form token only
// after the visitor asks to comment or to answer a comment.
(() => {
  'use strict';
  const TURNSTILE = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  // Themes often remove the outline that shows keyboard users where they are.
  const FOCUS = '.bp-comments :is(.bp-comments-open, .bp-comments-cancel):focus-visible, .bp-comments .bp-comments-form :is(input, textarea, button):focus-visible { outline: 2px solid currentColor !important; outline-offset: 2px !important; }';
  let turnstileLoad = null;

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    turnstileLoad ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TURNSTILE;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
      script.onerror = () => {
        turnstileLoad = null;
        reject(new Error('turnstile'));
      };
      document.head.appendChild(script);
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

  async function requestToken(postId, endpoint) {
    const response = await fetch(`${endpoint}/_bp/comment/token`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: postId }),
    });
    if (!response.ok) throw new Error(String(response.status));
    const body = await response.json();
    if (typeof body.token !== 'string') throw new Error('token');
    return body.token;
  }

  function element(tag, attributes = {}, text = '') {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    return node;
  }

  function field(form, id, name, label, input) {
    const row = element('p', { class: `comment-form-${name}` });
    row.append(element('label', { for: id }, label), input);
    form.append(row);
    return input;
  }

  // The page holds the texts, in the site's language.
  function textsOf(box) {
    try {
      return JSON.parse(box.dataset.texts);
    } catch {
      return null;
    }
  }

  function buildForm(box, postId, texts) {
    const prefix = `bp-comment-${postId}`;
    const form = element('form', { class: 'comment-form bp-comments-form', novalidate: '' });
    const comment = field(form, `${prefix}-comment`, 'comment', texts.text, element('textarea', { id: `${prefix}-comment`, rows: '6', maxlength: '5000', required: '' }));
    const author = field(form, `${prefix}-author`, 'author', texts.name, element('input', { id: `${prefix}-author`, type: 'text', maxlength: '245', autocomplete: 'name', required: '' }));
    const email = field(form, `${prefix}-email`, 'email', texts.email, element('input', { id: `${prefix}-email`, type: 'email', maxlength: '100', autocomplete: 'email', required: '' }));
    const url = field(form, `${prefix}-url`, 'url', texts.website, element('input', { id: `${prefix}-url`, type: 'url', maxlength: '200', autocomplete: 'url' }));
    // Left empty by people; filled by many bots.
    const trap = element('p', { 'aria-hidden': 'true', style: 'position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden' });
    const honeypot = element('input', { type: 'text', tabindex: '-1', autocomplete: 'off' });
    trap.append(element('label', {}, texts.trap), honeypot);
    form.append(trap);
    const widget = element('div', { class: 'bp-comments-turnstile' });
    form.append(widget);
    const status = element('p', { class: 'bp-comments-status', role: 'status', 'aria-live': 'polite' });
    const submit = element('button', { type: 'submit', class: 'submit' }, texts.submit);
    const actions = element('p', { class: 'form-submit' });
    actions.append(submit);
    form.append(actions, status);
    box.append(form);
    return { form, comment, author, email, url, honeypot, widget, status, submit };
  }

  // Puts the box right after a comment's own content, where WordPress puts its form.
  function placeBelow(box, link) {
    const id = link.dataset.bpReply;
    const below = [link.dataset.belowelement, `div-comment-${id}`, `comment-${id}`].map((name) => name && document.getElementById(name)).find(Boolean) ?? link.parentElement;
    if (below.tagName !== 'LI') {
      below.after(box);
      return;
    }
    // Only list items may stand in a list, so stay inside this one, before the answers it has.
    const answers = [...below.children].find((child) => /^[OU]L$/.test(child.tagName) && link.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (answers) answers.before(box);
    else below.append(box);
  }

  // Runs the box of a page. Returns what a Reply link does.
  function setUp(box, button, texts) {
    const postId = Number(box.dataset.postId);
    // Empty when the site's own Worker takes comments.
    const endpoint = box.dataset.endpoint ?? '';
    const builtIn = box.dataset.siteKey === BUILT_IN;
    const title = box.querySelector('.comment-reply-title');
    const heading = title.textContent;
    const note = box.querySelector('.bp-comments-note');
    const cancel = element('button', { type: 'button', class: 'bp-comments-cancel' }, texts.cancel);
    const home = document.createComment('');
    box.before(home);
    title.id = `bp-comment-${postId}-title`;

    let link = null; // The Reply link of the comment being answered.
    let parts = null; // The open form.
    let wanted = false; // Whether the visitor still waits for the form.
    let loading = false;
    let sending = false;
    let thanks = null;
    let token;
    let turnstile;
    let widgetId;
    let solving = null;

    const prepare = () => {
      solving = builtIn ? solve(token) : null;
      solving?.catch(() => {});
    };
    const drawCheck = () => {
      if (widgetId !== undefined) turnstile.remove?.(widgetId);
      widgetId = turnstile?.render(parts.widget, { sitekey: box.dataset.siteKey, action: 'comment' });
    };

    // Moves the box to the comment being answered, or back, and says so.
    function arrange() {
      if (link) placeBelow(box, link);
      else home.after(box);
      title.textContent = link ? link.dataset.bpReplyTo : heading;
      if (link) title.after(cancel);
      else cancel.remove();
      if (link || parts || thanks) button.remove();
      else note.after(button);
      if (!parts) return;
      // Read out with the first field, so that nobody answers the wrong comment.
      if (link) parts.comment.setAttribute('aria-describedby', title.id);
      else parts.comment.removeAttribute('aria-describedby');
      // The check lives in a frame, which starts over when it is moved.
      if (turnstile) drawCheck();
    }

    async function send(event) {
      event.preventDefault();
      if (sending || !parts.form.reportValidity()) return;
      if (!builtIn && !turnstile.getResponse(widgetId)) {
        parts.status.textContent = texts.check;
        return;
      }
      sending = true;
      parts.submit.setAttribute('aria-disabled', 'true');
      parts.status.textContent = texts.sending;
      const challenge = builtIn ? await solving.catch(() => '') : turnstile.getResponse(widgetId);
      let response = null;
      try {
        response = await fetch(`${endpoint}/_bp/comment`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            post_id: postId,
            comment_parent: link ? Number(link.dataset.bpReply) : 0,
            author: parts.author.value,
            email: parts.email.value,
            url: parts.url.value,
            comment: parts.comment.value,
            bp_hp: parts.honeypot.value,
            bp_token: token,
            'cf-turnstile-response': challenge,
          }),
        });
      } catch {
        // Reported below.
      }
      sending = false;
      if (response?.status === 202) {
        const said = element('p', { class: 'bp-comments-status', tabindex: '-1' }, texts.sent);
        if (widgetId !== undefined) turnstile.remove?.(widgetId);
        widgetId = undefined;
        if (link) {
          // The message stays below the comment; the box is free for the next one.
          box.before(said);
          link = null;
        } else {
          thanks = said;
          box.append(thanks);
        }
        parts.form.remove();
        parts = null;
        arrange();
        // The focused button is gone, so move there; this also reads the message out.
        said.focus();
        return;
      }
      turnstile?.reset(widgetId);
      parts.submit.removeAttribute('aria-disabled');
      if (response?.status === 429) {
        parts.status.textContent = texts.busy;
      } else if (response?.status === 400) {
        parts.status.textContent = texts.rejected;
      } else {
        parts.status.textContent = texts.failed;
      }
      if (response?.status === 400 || builtIn) {
        // The token may have expired while the form was open, and a solved check counts once.
        token = await requestToken(postId, endpoint).catch(() => token);
        prepare();
      }
    }

    async function open() {
      wanted = true;
      if (loading) return;
      loading = true;
      // aria-disabled rather than disabled: a disabled button drops keyboard focus.
      button.setAttribute('aria-disabled', 'true');
      box.querySelector('.bp-comments-status')?.remove();
      const notice = element('p', { class: 'bp-comments-status', role: 'status' }, texts.loading);
      box.append(notice);
      let failure = '';
      try {
        [token, turnstile] = await Promise.all([requestToken(postId, endpoint), builtIn ? null : loadTurnstile()]);
      } catch (error) {
        failure = error.message === '429' ? texts.wait : texts.unloaded;
      }
      loading = false;
      button.removeAttribute('aria-disabled');
      if (failure && wanted) {
        notice.textContent = failure;
        return;
      }
      notice.remove();
      if (!wanted) return;
      parts = buildForm(box, postId, texts);
      parts.form.addEventListener('submit', send);
      prepare();
      arrange();
      parts.comment.focus();
    }

    button.addEventListener('click', open);
    cancel.addEventListener('click', () => {
      if (sending) return;
      const from = link;
      link = null;
      wanted = false;
      if (!loading && !parts) box.querySelector('.bp-comments-status')?.remove();
      arrange();
      from.focus();
    });
    return (to) => {
      if (sending) return;
      thanks?.remove();
      thanks = null;
      const moved = link !== to;
      link = to;
      if (moved) arrange();
      if (parts) parts.comment.focus();
      else open();
    };
  }

  const style = document.createElement('style');
  style.textContent = FOCUS;
  document.head.append(style);
  // The build gives a page one box, for its own post.
  const box = document.querySelector('[data-bp-comments]');
  const button = box?.querySelector('.bp-comments-open');
  const texts = box ? textsOf(box) : null;
  if (!button || !texts || !/^[1-9][0-9]*$/.test(box.dataset.postId ?? '') || !box.dataset.siteKey) return;
  const reply = setUp(box, button, texts);
  button.hidden = false;
  for (const link of document.querySelectorAll('[data-bp-reply]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      reply(link);
    });
  }
  // Hidden in the page, because the links do nothing without this script.
  for (const hidden of document.querySelectorAll('[data-bp-script-only]')) {
    if (hidden.dataset.bpScriptOnly) hidden.setAttribute('style', hidden.dataset.bpScriptOnly);
    else hidden.removeAttribute('style');
    hidden.removeAttribute('data-bp-script-only');
  }
})();