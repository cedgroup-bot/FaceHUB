import { getSession, watchAuth } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;

try {
  runtime.session = await getSession();
  runtime.ready = true;
  window.dispatchEvent(new CustomEvent('facehub:backend-ready', { detail: runtime }));
  watchAuth((_event, session) => {
    runtime.session = session;
    window.dispatchEvent(new CustomEvent('facehub:auth-state', { detail: { session } }));
  });
} catch (error) {
  runtime.error = error;
  console.error('[FaceHUB] Supabase initialization failed:', error);
  window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error.message } }));
}
