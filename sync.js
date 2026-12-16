// Tylko zatwierdzone wybory trafiają na serwer. Klucz aktualizacji pozostaje w przeglądarce.
function createSync() {
  const running = new Set();
  let state, message, retryTimer;
  const storageKey = code => 'segmentation-sync-v1-' + code;
  const button = document.getElementById('retry');
  const dialogButton = document.getElementById('retryDialog');
  const enabled = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);

  function store(data) {
    try {
      localStorage.setItem(storageKey(data.code), JSON.stringify(data));
    } catch { failed = true; }
  }

  function show() {
    if (!state || state.code !== s.code) return;
    const pending = state.pending !== null;
    const loading = running.has(state.code);
    const previous = count() > 0 && ids.some(id => {
      const local = s.items[id], sent = state.last?.items[id];
      return local.confirmed && (!sent?.confirmed || local.time !== sent.time ||
        local.choice !== sent.choice || local.note !== sent.note);
    });
    const retry = enabled && !conflict && !loading && (pending || previous);
    const status = conflict ? 'Zmiana w innej karcie. Pobierz kopię JSON.' :
      !enabled ? 'Tryb lokalny. Pobierz kopię JSON.' :
      loading ? 'Trwa zapis na serwerze…' :
      pending ? message || 'Oczekuje na wysłanie.' :
      previous ? 'Ta sesja jest zapisana tylko lokalnie.' :
      state.revision ? '✓ Zapisano na serwerze · ' + state.saved + '/5' : 'Zapis po zatwierdzeniu';
    for (const id of ['cloud', 'cloudDialog']) {
      put(id, status);
      $(id).classList.toggle('alert', !loading && (pending || previous || conflict));
    }
    for (const btn of [button, dialogButton]) {
      btn.hidden = !retry;
      btn.textContent = previous ? 'Wyślij zatwierdzone wybory' : 'Ponów zapis';
    }
    if (count() === 5 && !pending && !previous && state.saved === 5 && !conflict)
      put('fileInfo', 'Dziękujemy za udział w badaniu. Wszystkie pięć wyborów jest na serwerze. Możesz zamknąć stronę lub pobrać własną kopię.');
  }

  async function send() {
    const data = state;
    if (!enabled || !data?.pending || conflict || running.has(data.code)) return;
    clearTimeout(retryTimer);
    const pending = data.pending;
    running.add(data.code);
    show();
    let retry = false;
    try {
      const response = await fetch('/api/wyniki', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pending), keepalive: true, signal: AbortSignal.timeout(20000)
      });
      if (response.status === 409) {
        message = 'Konflikt wersji. Zachowaj kopię JSON i skontaktuj się z prowadzącym.';
        return;
      }
      const ack = await response.json();
      if (!response.ok || !ack.saved || ack.revision !== pending.revision) throw Error();
      if (data.pending === pending) {
        data.pending = null;
        data.saved = ack.confirmed;
        if (state === data && !conflict) store(data);
      }
    } catch {
      message = 'Brak potwierdzenia zapisu. Ponów próbę lub pobierz JSON.';
      retry = true;
    } finally {
      running.delete(data.code);
      if (state === data) {
        show();
        if (data.pending && pending !== data.pending) send();
        else if (retry && data.pending) retryTimer = setTimeout(send, 30000);
      } else if (state.code === data.code) send();
    }
  }

  function submit() {
    if (!enabled || conflict || !count()) return;
    const previous = state.pending?.session || state.last;
    const clean = { format: s.format, code: s.code, created: s.created, order: s.order, index: s.index, items: {} };
    for (const id of ids) {
      const row = s.items[id];
      clean.items[id] = row.confirmed ? structuredClone(row) :
        previous?.items[id]?.confirmed ? previous.items[id] : { mapping: row.mapping, confirmed: false };
    }
    state.revision++;
    state.last = clean;
    state.pending = { secret: state.secret, revision: state.revision, session: clean };
    store(state);
    send();
  }

  function open() {
    clearTimeout(retryTimer);
    message = '';
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storageKey(s.code))); } catch {}
    state = saved?.code === s.code ? saved : {
      code: s.code, revision: 0, pending: null, saved: 0,
      secret: Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('')
    };
    show();
    if (state.pending) send();
  }

  button.onclick = dialogButton.onclick = () => state.pending ? send() : submit();
  addEventListener('online', send);
  addEventListener('beforeunload', e => {
    if (state?.pending) { e.preventDefault(); e.returnValue = ''; }
  });
  return { open, submit, show };
}
