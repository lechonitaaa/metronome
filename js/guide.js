// The ? Guide page: shows the guide in the language chosen in the app (English, French or Russian).

import { applyStatic, detectLang, getLang, LANGS, setLang, t } from "./i18n.js";
import { loadSettings, saveSettings } from "./store.js";

const settings = loadSettings();
const select = document.getElementById("lang");

function applyLang(code) {
  setLang(code);
  applyStatic();
  document.title = t("guide.pageTitle");
}

for (const [code, name] of Object.entries(LANGS)) select.append(new Option(name, code));
applyLang(detectLang(settings.lang));
select.value = getLang();
select.addEventListener("change", () => {
  settings.lang = select.value;
  saveSettings(settings);
  applyLang(select.value);
});
