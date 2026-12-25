/*
 * Optional sync through Supabase: reading position, complete marks and a few settings.
 * PDFs are never sent. Everything is saved on the device first, so the reader works the
 * same signed out or offline, and catches up on the next sync.
 */

const URL = 'https://hacdaoyfcxjulmnfxujd.supabase.co';
// Meant to be public: row-level security limits each account to its own rows.
const KEY = 'sb_publishable_r-6oETbyk4XgUi1Uoqzjew_A5CbJLxD';
const SESSION_KEY = 'br.auth';

const LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js';
const LIB_HASH = 'sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p';

let clientPromise = null;
/** Load the Supabase library, only once syncing is actually used. */
function client() {
  clientPromise ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = LIB;
    script.integrity = LIB_HASH;
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve(window.supabase.createClient(URL, KEY, {
      auth: { storageKey: SESSION_KEY, detectSessionInUrl: false },
    }));
    script.onerror = () => {
      script.remove();
      clientPromise = null; // try again next time
      reject(new Error('Couldn’t reach the sync service'));
    };
    document.head.append(script);
  });
  return clientPromise;
}

const time = (iso) => Date.parse(iso) || 0;
const iso = (ms) => new Date(ms || 0).toISOString();
const check = ({ data, error }) => { if (error) throw error; return data; };

/**
 * local: { books(), applyBook(id, changes), settings(), applySettings(values, at) }
 * onStatus: called with { email, state: 'out' | 'syncing' | 'ok' | 'error' }
 */
export function createSync(local, onStatus) {
  let running = null;
  let again = false;
  let timer = 0;

  const signedIn = () => {
    try { return !!localStorage.getItem(SESSION_KEY); } catch { return false; }
  };

  async function run() {
    let email = '';
    try {
      const sb = await client();
      const { session } = check(await sb.auth.getSession());
      if (!session) { onStatus({ state: 'out' }); return; }
      email = session.user.email;
      onStatus({ email, state: 'syncing' });
      await syncBooks(sb, session.user.id);
      await syncSettings(sb, session.user.id);
      onStatus({ email, state: 'ok' });
    } catch (err) {
      console.warn('Sync failed', err);
      onStatus({ email, state: signedIn() ? 'error' : 'out' });
    }
  }

  async function syncBooks(sb, userId) {
    const remote = new Map(check(await sb.from('reader_books').select()).map((r) => [r.book_id, r]));
    const push = [];
    for (const book of await local.books()) {
      const r = remote.get(book.id);
      const positionAt = book.positionAt || 0, completeAt = book.completeAt || 0;
      const changes = {};
      if (time(r?.position_at) > positionAt) {
        Object.assign(changes, {
          page: r.page, progress: r.progress, position: r.position, positionAt: time(r.position_at),
        });
      }
      if (time(r?.complete_at) > completeAt) {
        Object.assign(changes, { complete: r.complete, completeAt: time(r.complete_at) });
      }
      if (Object.keys(changes).length) await local.applyBook(book.id, changes);
      // The database keeps whichever half is newer, so it's safe to send both.
      if (positionAt > time(r?.position_at) || completeAt > time(r?.complete_at)) {
        push.push({
          user_id: userId,
          book_id: book.id,
          title: book.title,
          num_pages: book.numPages ?? null,
          page: book.page ?? null,
          progress: book.progress ?? null,
          position: book.position ?? null,
          position_at: iso(positionAt),
          complete: !!book.complete,
          complete_at: iso(completeAt),
        });
      }
    }
    if (push.length) check(await sb.from('reader_books').upsert(push, { onConflict: 'user_id,book_id' }));
  }

  async function syncSettings(sb, userId) {
    const r = check(await sb.from('reader_settings').select().maybeSingle());
    const { values, at } = local.settings();
    if (time(r?.updated_at) > at) {
      local.applySettings(r.settings, time(r.updated_at));
    } else if (at > time(r?.updated_at)) {
      check(await sb.from('reader_settings')
        .upsert({ user_id: userId, settings: values, updated_at: iso(at) }, { onConflict: 'user_id' }));
    }
  }

  /** Sync now. A call during a sync runs one more afterwards, to pick up later changes. */
  function now() {
    clearTimeout(timer);
    if (!signedIn()) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await run(); } while (again && signedIn());
    })().finally(() => { running = null; });
    return running;
  }

  return {
    now,
    signedIn,
    soon() {
      clearTimeout(timer);
      if (signedIn()) timer = setTimeout(now, 3000);
    },
    async signIn(email, password) {
      const sb = await client();
      check(await sb.auth.signInWithPassword({ email, password }));
      return now();
    },
    async signOut() {
      clearTimeout(timer);
      // Only this device; other devices and apps on the account stay signed in.
      const sb = await client().catch(() => null);
      await sb?.auth.signOut({ scope: 'local' }).catch(() => {});
      try { localStorage.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
      onStatus({ state: 'out' });
    },
  };
}
