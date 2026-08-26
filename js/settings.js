// Persistent user settings (localStorage)

const KEY = 'freeflow.settings';

const defaults = {
  apiKey: '',
  lang: 'zh-CN',
  sensitivity: 1.0,
  showRibbon: true,
  speakerBeta: true,   // speaker attribution (Beta)
  asrEngine: 'cloud',  // 'cloud' | 'local-small' | 'local-large'
};

export const settings = { ...defaults, ...load() };

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; }
  catch { return {}; }
}

export function saveSettings(patch) {
  Object.assign(settings, patch);
  localStorage.setItem(KEY, JSON.stringify(settings));
}

export function bindSettingsUI({ onSave }) {
  const panel = document.getElementById('settings-panel');
  const apiKey = document.getElementById('set-apikey');
  const lang = document.getElementById('set-lang');
  const sens = document.getElementById('set-sens');
  const sensVal = document.getElementById('set-sens-val');
  const ribbon = document.getElementById('set-ribbon');
  const speaker = document.getElementById('set-speaker');
  const asr = document.getElementById('set-asr');

  document.getElementById('btn-settings').addEventListener('click', () => {
    apiKey.value = settings.apiKey;
    lang.value = settings.lang;
    sens.value = settings.sensitivity;
    sensVal.textContent = Number(settings.sensitivity).toFixed(2);
    ribbon.checked = settings.showRibbon;
    speaker.checked = settings.speakerBeta;
    asr.value = settings.asrEngine;
    panel.showModal();
  });

  sens.addEventListener('input', () => { sensVal.textContent = Number(sens.value).toFixed(2); });

  document.getElementById('btn-settings-save').addEventListener('click', () => {
    saveSettings({
      apiKey: apiKey.value.trim(),
      lang: lang.value,
      sensitivity: Number(sens.value),
      showRibbon: ribbon.checked,
      speakerBeta: speaker.checked,
      asrEngine: asr.value,
    });
    panel.close();
    onSave?.(settings);
  });

  document.getElementById('btn-settings-close').addEventListener('click', () => panel.close());
}
