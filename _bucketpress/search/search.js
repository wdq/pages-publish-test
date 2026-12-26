(() => {
  'use strict';
  const MAX_RESULTS = 50;
  const SNIPPET_BEFORE = 60;
  const SNIPPET_AFTER = 120;
  const page = window.document;
  const list = page.querySelector('[data-bucketpress-search-results]');
  const status = page.querySelector('[data-bucketpress-search-status]');
  const template = page.querySelector('template[data-bucketpress-search-result]');
  const title = page.querySelector('title[data-bucketpress-title]');
  if (!list || !status) return;
  // The page holds the texts, in the site's language.
  const texts = JSON.parse(status.getAttribute('data-bucketpress-texts'));
  const say = (text, values = {}) => { status.textContent = text.replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole); };
  // Forms that submit to this page are handled in place.
  const forms = [...page.forms].filter((form) => {
    try {
      return new URL(form.action, window.location.href).pathname === window.location.pathname;
    } catch {
      return false;
    }
  });
  const fields = forms.flatMap((form) => [...form.querySelectorAll('input[name="s"], input[name="q"]')]);
  // Case- and accent-insensitive folding that records each folded character's
  // source offset, so highlights map back onto the original text.
  const fold = (value) => {
    let folded = '';
    const offsets = [];
    for (let index = 0; index < value.length;) {
      const character = String.fromCodePoint(value.codePointAt(index));
      const part = character.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s/gu, ' ');
      for (let copy = 0; copy < part.length; copy += 1) offsets.push(index);
      folded += part;
      index += character.length;
    }
    offsets.push(value.length);
    return { folded, offsets };
  };
  const key = (value) => fold(value || '').folded.replace(/ +/gu, ' ').trim();
  // Appends the highlighted context around the first match to a node.
  const snippet = (text, terms, into) => {
    const { folded, offsets } = fold(text);
    const first = Math.min(...terms.map((term) => folded.indexOf(term)).filter((position) => position >= 0));
    if (!Number.isFinite(first)) return false;
    const start = Math.max(0, first - SNIPPET_BEFORE);
    const end = Math.min(folded.length, first + SNIPPET_AFTER);
    const ranges = [];
    terms.forEach((term) => {
      for (let position = folded.indexOf(term, start); position >= 0 && position < end; position = folded.indexOf(term, position + term.length)) {
        ranges.push([position, Math.min(position + term.length, end)]);
      }
    });
    ranges.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
    if (start > 0) into.append('… ');
    let cursor = start;
    ranges.forEach(([from, to]) => {
      if (from < cursor) return;
      into.append(text.slice(offsets[cursor], offsets[from]));
      const mark = page.createElement('mark');
      mark.textContent = text.slice(offsets[from], offsets[to]);
      into.append(mark);
      cursor = to;
    });
    into.append(text.slice(offsets[cursor], offsets[end]));
    if (end < folded.length) into.append(' …');
    return true;
  };
  const summary = (document, terms, into) => {
    if (!snippet(document.text, terms, into) && document.description) into.append(document.description);
  };
  // A result in the theme's own markup, from the page's template.
  const themed = (document, terms) => {
    const item = template.content.firstElementChild.cloneNode(true);
    item.querySelectorAll('[data-bucketpress-link]').forEach((link) => {
      link.href = document.url;
      if (link.getAttribute('data-bucketpress-link') === 'title') link.textContent = document.title;
    });
    const excerpt = item.querySelector('[data-bucketpress-excerpt]');
    if (excerpt) {
      const paragraph = excerpt.tagName === 'P' ? excerpt : page.createElement('p');
      summary(document, terms, paragraph);
      if (paragraph !== excerpt && paragraph.childNodes.length) excerpt.append(paragraph);
    }
    return item;
  };
  const plain = (document, terms) => {
    const item = page.createElement(list.tagName === 'OL' || list.tagName === 'UL' ? 'li' : 'article');
    const link = page.createElement('a');
    link.href = document.url;
    link.textContent = document.title;
    item.append(link);
    const paragraph = page.createElement('p');
    summary(document, terms, paragraph);
    if (paragraph.childNodes.length) item.append(paragraph);
    return item;
  };
  const showQuery = (query) => {
    page.querySelectorAll('[data-bucketpress-search-query]').forEach((node) => { node.textContent = query; });
    if (title) page.title = title.getAttribute('data-bucketpress-title').replace('{query}', query);
    fields.forEach((field) => { field.value = query; });
  };
  const render = (documents, query) => {
    showQuery(query);
    const phrase = key(query);
    const terms = [...new Set(phrase.split(' ').filter(Boolean))];
    list.replaceChildren();
    if (!terms.length) {
      say(texts.enter);
      return;
    }
    const matches = documents.map((entry) => {
      const combined = `${entry.titleKey} ${entry.descriptionKey} ${entry.textKey}`;
      if (!terms.every((term) => combined.includes(term))) return null;
      let score = entry.titleKey.includes(phrase) ? 50 : (entry.textKey.includes(phrase) ? 10 : 0);
      terms.forEach((term) => { score += entry.titleKey.includes(term) ? 20 : (entry.descriptionKey.includes(term) ? 8 : 5); });
      return { entry, score };
    }).filter(Boolean).sort((left, right) => right.score - left.score
      || left.entry.document.title.localeCompare(right.entry.document.title)
      || left.entry.document.url.localeCompare(right.entry.document.url));
    if (!matches.length) {
      say(texts.none, { query });
      return;
    }
    say(matches.length > MAX_RESULTS ? texts.shown : texts.count, { count: matches.length, shown: MAX_RESULTS });
    const build = template && template.content.firstElementChild ? themed : plain;
    matches.slice(0, MAX_RESULTS).forEach(({ entry }) => list.append(build(entry.document, terms)));
  };
  fetch('index.json', { credentials: 'same-origin' }).then((response) => {
    if (!response.ok) throw new Error('Search index unavailable.');
    return response.json();
  }).then((index) => {
    const documents = index.documents.map((document) => ({
      document,
      titleKey: key(document.title),
      descriptionKey: key(document.description),
      textKey: key(document.text),
    }));
    const parameters = new URLSearchParams(window.location.search);
    const initial = parameters.get('q') || parameters.get('s') || '';
    forms.forEach((form) => {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const field = form.querySelector('input[name="s"], input[name="q"]');
        const query = field ? field.value : '';
        const next = new URL(window.location.href);
        next.search = '';
        next.searchParams.set(field ? field.name : 's', query);
        window.history.replaceState(null, '', next);
        render(documents, query);
      });
    });
    render(documents, initial);
  }).catch(() => { say(texts.unavailable); });
})();