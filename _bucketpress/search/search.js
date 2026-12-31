(() => {
  'use strict';
  const RESULTS = 10;
  const MAX_WORDS = 40;
  const PLACES = 4096;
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
  // The words of a search, split like Export\SearchParts splits the pages.
  const UNSPACED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
  const RUNS = new RegExp(`[${UNSPACED}]+|(?:(?![${UNSPACED}])[\\p{L}\\p{N}\\p{M}])+`, 'gu');
  const STARTS_UNSPACED = new RegExp(`^[${UNSPACED}]`, 'u');
  const split = (value) => [...new Set((value.toLowerCase().match(RUNS) || []).flatMap((run) => {
    if (!STARTS_UNSPACED.test(run)) return [key(run)];
    const letters = [...run];
    return letters.length < 3 ? [key(run)] : letters.slice(1).map((letter, index) => key(letters[index] + letter));
  }))].filter(Boolean);
  // What is left of a word without the endings English and German add, or the word itself.
  const ENDINGS = ['ungen', 'ings', 'ing', 'ung', 'ies', 'ern', 'ens', 'est', 'en', 'er', 'es', 'em', 'ed', 'e', 'n', 's', 'y'];
  const stem = (word) => {
    for (const ending of ENDINGS) {
      if (!word.endsWith(ending)) continue;
      const rest = word.slice(0, -ending.length);
      const single = rest.length > 3 && rest.at(-1) === rest.at(-2) ? rest.slice(0, -1) : rest;
      if (single.length >= (single === rest ? 4 : 3)) return single;
    }
    return word;
  };
  // Whether two words differ by at most this many typed letters.
  const near = (one, other, most) => {
    if (Math.abs(one.length - other.length) > most) return false;
    let before = [...Array(other.length + 1).keys()];
    let earlier = null;
    for (let row = 1; row <= one.length; row += 1) {
      const now = [row];
      for (let column = 1; column <= other.length; column += 1) {
        const same = one[row - 1] === other[column - 1];
        let least = Math.min(before[column] + 1, now[column - 1] + 1, before[column - 1] + (same ? 0 : 1));
        // Two letters in the wrong order are one mistake.
        if (earlier && column > 1 && one[row - 1] === other[column - 2] && one[row - 2] === other[column - 1]) least = Math.min(least, earlier[column - 2] + 1);
        now.push(least);
      }
      if (Math.min(...now) > most) return false;
      earlier = before;
      before = now;
    }
    return before[other.length] <= most;
  };
  // Lists the site's words that a word of the search may mean, the closest first.
  const meant = (term, words) => {
    const base = stem(term);
    const found = [];
    words.forEach(({ word, folded }) => {
      let worth = 0;
      if (folded === term) worth = 1;
      else if (folded.startsWith(term)) worth = 0.7;
      else if (base.length >= 3 && folded.startsWith(base) && folded.length - base.length <= 4) worth = 0.6;
      else if (term.length >= 3 && folded.includes(term)) worth = 0.4;
      if (worth) found.push({ word, folded, worth });
    });
    if (!found.length && term.length >= 4) {
      const most = term.length >= 8 ? 2 : 1;
      words.forEach(({ word, folded }) => {
        if (folded[0] === term[0] && near(term, folded, most)) found.push({ word, folded, worth: 0.3 });
      });
    }
    return found.sort((left, right) => right.worth - left.worth || left.folded.length - right.folded.length || (left.folded < right.folded ? -1 : 1)).slice(0, MAX_WORDS);
  };
  // The same number as Export\SearchParts::hash().
  const hash = (text) => new TextEncoder().encode(text).reduce((sum, byte) => (sum * 31 + byte) % 1000003, 7);
  const loaded = new Map();
  const load = (name) => {
    if (!loaded.has(name)) {
      const file = fetch(`parts/${name}.json`, { credentials: 'same-origin' }).then((response) => {
        if (!response.ok) throw new Error('Search index unavailable.');
        return response.json();
      });
      loaded.set(name, file);
      file.catch(() => loaded.delete(name));
    }
    return loaded.get(name);
  };
  let vocabulary = null;
  const loadWords = () => {
    vocabulary ??= load('words').then((index) => {
      let before = [];
      const words = (index.words ? index.words.split(' ') : []).map((entry) => {
        before = [...before.slice(0, Number.parseInt(entry[0], 36)), ...entry.slice(1)];
        const word = before.join('');
        return { word, folded: key(word) };
      });
      return { index, words };
    });
    vocabulary.catch(() => { vocabulary = null; });
    return vocabulary;
  };
  // Finds the pages that have every word, the best first, and the words that were found.
  const find = async (terms) => {
    const { index, words } = await loadWords();
    const groups = terms.map((term) => meant(term, words));
    if (groups.some((group) => !group.length)) return { pages: [], marks: [] };
    const files = [...new Set(groups.flat().map(({ word }) => hash(word) % index.word_files))];
    const entries = new Map(await Promise.all(files.map(async (file) => [file, await load(`w${file}`)])));
    let scores = null;
    groups.forEach((group) => {
      const now = new Map();
      group.forEach(({ word, worth }) => {
        const list = entries.get(hash(word) % index.word_files)[word] || [];
        for (let at = 0; at < list.length; at += 2) now.set(list[at], Math.max(now.get(list[at]) || 0, list[at + 1] * worth));
      });
      scores = scores === null ? now : new Map([...now].filter(([number]) => scores.has(number)).map(([number, score]) => [number, score + scores.get(number)]));
    });
    return {
      pages: [...scores].sort((left, right) => right[1] - left[1] || left[0] - right[0]),
      marks: [...new Set(groups.flat().map(({ folded }) => folded))].sort((left, right) => right.length - left.length),
    };
  };
  // Reads pages. One that changed since the list of words was made is left out.
  const read = async (pages, marks) => (await Promise.all(pages.map(async ([number, score]) => {
    const entry = (await load(`p${Math.floor(number / PLACES)}`))[number % PLACES];
    if (!entry) return null;
    const [url, name, description, text] = entry;
    const all = key(`${name} ${description} ${text}`);
    return marks.some((mark) => all.includes(mark)) ? { document: { url, title: name, description, text }, score } : null;
  }))).filter(Boolean);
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
  const more = page.createElement('button');
  more.type = 'button';
  more.className = 'wp-element-button button bucketpress-search-more';
  more.textContent = texts.more;
  let latest = 0;
  const render = async (query) => {
    latest += 1;
    const mine = latest;
    showQuery(query);
    const phrase = key(query);
    const terms = split(query);
    more.remove();
    list.replaceChildren();
    if (!terms.length) {
      say(texts.enter);
      return;
    }
    try {
      const { pages, marks } = await find(terms);
      if (mine !== latest) return;
      if (!pages.length) {
        say(texts.none, { query });
        return;
      }
      const build = template && template.content.firstElementChild ? themed : plain;
      let shown = 0;
      const show = async () => {
        const batch = await read(pages.slice(shown, shown + RESULTS), marks);
        if (mine !== latest) return null;
        // The words next to each other, as they were typed, are what was meant.
        const worth = ({ document, score }) => score + (key(document.title).includes(phrase) ? 50 : (key(document.text).includes(phrase) ? 10 : 0));
        const items = batch.map((entry) => ({ entry, worth: worth(entry) }))
          .sort((left, right) => right.worth - left.worth || left.entry.document.title.localeCompare(right.entry.document.title))
          .map(({ entry }) => build(entry.document, marks));
        items.forEach((item) => list.append(item));
        shown = Math.min(pages.length, shown + RESULTS);
        say(shown < pages.length ? texts.shown : texts.count, { count: pages.length, shown });
        if (shown < pages.length) list.after(more);
        else more.remove();
        return items[0] || null;
      };
      more.onclick = async () => {
        more.disabled = true;
        try {
          const first = await show();
          // The button may be gone, and what is new begins here.
          const link = first && first.querySelector('a[href]');
          if (link) link.focus();
        } catch {
          say(texts.unavailable);
        }
        more.disabled = false;
      };
      await show();
    } catch {
      if (mine === latest) say(texts.unavailable);
    }
  };
  const parameters = new URLSearchParams(window.location.search);
  forms.forEach((form) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const field = form.querySelector('input[name="s"], input[name="q"]');
      const query = field ? field.value : '';
      const next = new URL(window.location.href);
      next.search = '';
      next.searchParams.set(field ? field.name : 's', query);
      window.history.replaceState(null, '', next);
      render(query);
    });
  });
  render(parameters.get('q') || parameters.get('s') || '');
})();