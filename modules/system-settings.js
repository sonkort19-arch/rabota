"use strict";

(function (global) {
  function createSystemSettings({ root, checkConnection, owner=true, navigate = key => global.__rdNavigate?.(key) }) {
    const document = root.ownerDocument;
    const browser = document.defaultView;
    const rows = new Map();
    let activeCheck = null;
    const node = (tag, text, className) => {
      const element = document.createElement(tag);
      element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    const heading = node("h3", "Диагностика");
    const summary = node("dl", "", "rd-system-status");
    function addRow(key, label) {
      const row = node("div", "");
      const value = node("dd", "");
      rows.set(key, value);
      row.append(node("dt", label), value);
      summary.append(row);
    }
    const report = (key, message) => { rows.get(key).textContent = message; };
    addRow("release", "Версия оболочки");
    addRow("commit", "Коммит Vercel");
    addRow("network", "Сеть");
    addRow("pwa", "Обновление PWA");
    addRow("database", "Сеанс CRM в Supabase");
    const check = node("button", "Проверить сервисы", "secondary");
    check.type = "button";
    const status = node("p", "");
    status.setAttribute("role", "status");

    function updateBrowserState() {
      report("release", document.documentElement.dataset.crmRelease || "Не указана");
      report("network", browser.navigator.onLine ? "Подключена" : "Нет соединения");
      const worker = browser.navigator.serviceWorker;
      report("pwa", worker?.controller ? "Открыта управляемая оболочка" :
        worker ? "Эта вкладка ещё не управляется service worker" : "Недоступно в этом браузере");
    }
    async function readCommit(signal) {
      const response = await browser.fetch("/api/app-version", { signal, cache: "no-store" });
      if (!response.ok) throw Error();
      const payload = await response.json();
      return /^[a-f0-9]{40}$/i.test(payload.commit || "") ? payload.commit : null;
    }
    async function runCheck() {
      if (activeCheck) return;
      const controller = new AbortController();
      activeCheck = controller;
      check.disabled = true;
      status.textContent = "Проверяем сервисы…";
      updateBrowserState();
      const deadline = browser.setTimeout(() => controller.abort(), 9000);
      try {
        const [deployment, database] = await Promise.allSettled([
          readCommit(controller.signal),
          Promise.resolve().then(() => checkConnection(controller.signal))
        ]);
        if (activeCheck !== controller) return;
        const authenticated = database.status === "fulfilled" && database.value === true;
        report("database", authenticated ? "Доступ активен" : "Доступ не подтверждён");
        report("commit", deployment.status !== "fulfilled" ? "Сведения недоступны" :
          deployment.value || "Не указан в окружении");
        status.textContent = authenticated && deployment.status === "fulfilled" ?
          "Проверка завершена." : "Проверьте соединение и повторите диагностику.";
      } finally {
        browser.clearTimeout(deadline);
        if (activeCheck === controller) {
          activeCheck = null;
          check.disabled = false;
        }
      }
    }
    check.addEventListener("click", runCheck);

    const operations = node("p", "");
    for (const [label, view] of [["Журнал финансовых операций", "finance"], ["Заказы и история переносов", "orders"]]) {
      const button = node("button", label, "secondary");
      button.type = "button";
      button.addEventListener("click", () => navigate(view));
      operations.append(button);
    }
    const backup = node("a", "Открыть резервные копии в Supabase", "secondary");
    backup.href = "https://supabase.com/dashboard/project/yedzfmibceboncrytbqz/database/backups";
    backup.target = "_blank";
    backup.rel = "noopener noreferrer";
    root.replaceChildren(heading, summary, check, status);
    if(owner)root.append(node("h3", "Журналы операций"), operations,
      node("h3", "Резервное копирование"), backup);
    function reset() {
      const previous = activeCheck;
      activeCheck = null;
      previous?.abort();
      check.disabled = false;
      updateBrowserState();
      status.textContent = "";
      report("database", "Проверка не запускалась");
      report("commit", "Проверка не запускалась");
    }
    reset();
    return { reset, activate: updateBrowserState };
  }

  if (global) {
    global.__rdCreateSystemSettings = createSystemSettings;
    global.__rdEmployeeSystemSection = () => {
      let view;
      return {
        allowed:()=>global.__rdCan("settings.system"),
        mount(root){
          view=createSystemSettings({root,owner:false,async checkConnection(signal){
            if(!global.__rdCan("settings.system"))return false;
            const actor=currentUser?.id, role=currentRole;
            if(!actor)return false;
            const rows=await dbRequest("rabota_members?select=role&user_id=eq."+
              encodeURIComponent(actor)+"&active=eq.true&limit=1","GET",undefined,{signal});
            return actor===currentUser?.id&&rows[0]?.role===role&&global.__rdCan("settings.system");
          }});
        },
        enter:()=>view.activate(),reset:()=>view?.reset()
      };
    };
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { createSystemSettings };
})(typeof window !== "undefined" ? window : null);
