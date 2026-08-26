// Web Speech API wrapper: continuous recognition with auto-restart.
// Chrome-only for the prototype (webkitSpeechRecognition); the iOS port will
// use SFSpeechRecognizer instead (on-device — no network dependency).
//
// Chrome streams audio to Google's servers, so an unstable network kills or
// stalls recognition sessions, and text that was heard but not yet finalized
// is normally discarded. Three mitigations here:
//   1. Interim salvage — when a session ends, pending interim text is promoted
//      to a final segment instead of being lost.
//   2. Fast watchdog — a session with no events for 8s is aborted (abort
//      triggers onend → salvage + restart).
//   3. onStatus('network') lets the UI show that recognition is reconnecting.
//
// Emits: onSegment({t, text}) for finalized phrases, onInterim(text) for
// in-progress text shown in the ribbon.

export function createTranscriber({ lang, onSegment, onInterim, onUnavailable, onStatus }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    onUnavailable?.();
    return { start() {}, stop() {}, setLang() {} };
  }

  let rec = null;
  let running = false;
  let currentLang = lang;
  let lastEventAt = 0;
  let watchdog = null;
  let pendingInterim = '';
  let pendingInterimAt = 0;

  function salvageInterim() {
    if (pendingInterim.trim()) {
      onSegment?.({ t: pendingInterimAt || Date.now(), text: pendingInterim.trim() });
    }
    pendingInterim = '';
    pendingInterimAt = 0;
  }

  function build() {
    rec = new SR();
    rec.lang = currentLang;
    rec.continuous = true;
    rec.interimResults = true;

    rec.onstart = () => { lastEventAt = Date.now(); };

    rec.onresult = (e) => {
      lastEventAt = Date.now();
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (!text) continue;
        if (r.isFinal) {
          onSegment?.({ t: Date.now(), text });
          pendingInterim = '';
          pendingInterimAt = 0;
        } else {
          interim += text;
        }
      }
      if (interim) {
        pendingInterim = interim;
        if (!pendingInterimAt) pendingInterimAt = Date.now();
        onInterim?.(interim);
      }
    };

    // Sessions end routinely (~every minute) and on any network hiccup —
    // salvage what was heard, then restart while running.
    rec.onend = () => {
      if (!running) return;
      salvageInterim();
      safeStart();
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        running = false;
        onUnavailable?.(e.error);
        return;
      }
      if (e.error === 'network') onStatus?.('network');
      // onend fires after onerror and handles salvage + restart.
    };
  }

  function safeStart() {
    try { rec.start(); }
    catch { setTimeout(() => { if (running) safeStart(); }, 500); }
  }

  return {
    start() {
      running = true;
      build();
      safeStart();
      // Stalled session (no events, no onend — a known Chrome failure mode on
      // bad networks): abort after 8s of silence; onend then salvages+restarts.
      watchdog = setInterval(() => {
        if (running && Date.now() - lastEventAt > 8000) {
          lastEventAt = Date.now();
          onStatus?.('network');
          try { rec.abort(); } catch {}
        }
      }, 3000);
    },
    stop() {
      running = false;
      clearInterval(watchdog);
      salvageInterim();   // keep the last words even if never finalized
      try { rec?.stop(); } catch {}
    },
    setLang(l) { currentLang = l; },
  };
}
