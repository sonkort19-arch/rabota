"use strict";
window.__rdCreateGrowth = function createGrowth({root, dbRequest, scrollToTop = () => window.scrollTo(0, 0)}) {
  const ZONE = "Europe/Moscow";
  const $ = id => root.querySelector("#" + id);
  const periodButtons = root.querySelectorAll("[data-period]");
  const pendingTasks = new Map();
  let ownerId = null;
  let generation = 0;
  let rows = null;
  let mode = "day";
  let selectedMonth = "";
  let selectedWeek = "";
  let selectedYear = "";
  let statusFilter = "all";
  let renderedOn = "";
  let read = null;
  let editor = null;
  const createIntents = window.__rdCreateWriteIntents?.("growth-create");

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const todayFormat = new Intl.DateTimeFormat("sv-SE", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  });
  const moscowToday = () => todayFormat.format(new Date());
  const datePlus = (iso, days) => {
    const date = new Date(iso + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const weekStart = iso => {
    const day = new Date(iso + "T12:00:00Z").getUTCDay();
    return datePlus(iso, -((day + 6) % 7));
  };
  const monthPlus = (value, offset) => {
    const d = new Date(value + "-01T12:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + offset);
    return d.toISOString().slice(0, 7);
  };
  const prettyDate = iso => new Intl.DateTimeFormat("ru-RU", {
    timeZone: "UTC", day: "numeric", month: "long"
  }).format(new Date(iso + "T12:00:00Z"));
  const prettyMonth = iso => {
    const name = new Intl.DateTimeFormat("ru-RU", {
      timeZone: "UTC", month: "long", year: "numeric"
    }).format(new Date(iso.slice(0, 7) + "-01T12:00:00Z"));
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  const sectionTitle = (title, subtitle) => {
    const container = el("div");
    container.append(el("div", "gw-section-head"));
    container.firstChild.append(el("h2", "", title));
    if (subtitle) container.append(el("p", "gw-sub", subtitle));
    return container;
  };
  const empty = (title, info = "") => {
    const node = el("div", "gw-empty");
    node.append(el("strong", "", title));
    if (info) node.append(el("p", "", info));
    return node;
  };
  const notice = message => { $("gwNotice").textContent = message || ""; };

  function setLoadStatus(message, error = false) {
    $("gwLoadStatus").textContent = message;
    $("gwRetry").hidden = !error;
    $("gwLoad").hidden = !message;
  }
  const strategyItems = (kind, year) => (rows || []).filter(item =>
    item.kind === kind && item.start_on.slice(0, 4) === year);
  function strategyYear() {
    if (selectedYear) return selectedYear;
    const thisYear = renderedOn.slice(0, 4);
    const years = (rows || []).filter(row => row.kind === "year").map(row => row.start_on.slice(0, 4));
    return years.includes(thisYear) ? thisYear : years.at(-1) || thisYear;
  }
  function drawTarget() {
    const year = strategyYear();
    const goal = strategyItems("year", year)[0];
    const months = strategyItems("month", year);
    const done = months.filter(item => item.completed).length;
    const caption = root.querySelector(".gw-hero-caption");
    if (caption) caption.textContent = "Годовая цель · " + year;
    $("gwTarget").textContent = goal?.target_rub != null
      ? new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Number(goal.target_rub)) + " ₽/мес."
      : goal?.title || (rows ? "Цель не задана" : "—");
    const unit = root.querySelector(".gw-hero-subtitle");
    if (unit) unit.hidden = goal?.target_rub == null;
    const meta = $("gwYearMeta");
    meta.replaceChildren();
    if (!rows) return;
    if (!months.length) {
      meta.textContent = "Месячных целей нет";
      return;
    }
    const progress = el("progress", "gw-progress");
    progress.max = months.length;
    progress.value = done;
    progress.setAttribute("aria-label", "Выполнение месячных целей");
    meta.append(el("div", "", "Выполнено " + done + " из " + months.length + " месячных целей"), progress);
  }
  async function toggleTask(item, checked, input) {
    if (!ownerId || pendingTasks.has(item.id) || window.__rdCan?.("growth.edit",true)===false) return;
    const account = generation;
    const write = { checked, reconcile: false };
    pendingTasks.set(item.id, write);
    input.disabled = true;
    notice("");
    let invalidReceipt = false;
    try {
      const previousStamp = Date.parse(item.updated_at);
      const stamp = new Date(Math.max(Date.now(), Number.isFinite(previousStamp) ? previousStamp + 1 : 0)).toISOString();
      const payload = { completed: checked, completed_at: checked ? stamp : null, updated_at: stamp };
      const updated = await dbRequest("rabota_growth_plan?id=eq." + encodeURIComponent(item.id) +
        "&owner_id=eq." + encodeURIComponent(ownerId) +
        (item.updated_at ? "&updated_at=eq." + encodeURIComponent(item.updated_at) : ""), "PATCH", payload);
      if (account !== generation) return;
      if (!Array.isArray(updated) || updated.length !== 1 || updated[0]?.id !== item.id || updated[0].completed !== checked) {
        invalidReceipt = true;
        throw new Error("Не удалось подтвердить отметку.");
      }
      const completion = { completed: checked, completed_at: updated[0].completed_at, updated_at: updated[0].updated_at || stamp };
      if (rows) rows = rows.map(row => row.id === item.id ? { ...row, ...completion } : row);
      // A read that started before the write may still return the previous mark.
      read?.completions.set(item.id, completion);
    } catch (error) {
      if (account !== generation) return;
      const status = Number(error?.status);
      if (!invalidReceipt && !(error instanceof TypeError) && error?.name !== "AbortError" && status !== 408 && !(status >= 500)) {
        notice(error?.message || "Не удалось сохранить отметку.");
        return;
      }
      write.reconcile = true;
      notice("Проверяем актуальное состояние отметки…");
      render();
      // A read that started before the write cannot confirm its outcome.
      read = null;
      await refresh();
    } finally {
      if (account === generation && !write.reconcile && pendingTasks.get(item.id) === write) {
        pendingTasks.delete(item.id);
        render();
      }
    }
  }
  function taskRow(item, info) {
    const write = pendingTasks.get(item.id);
    const row = el("label", "gw-task" + (item.completed && !write?.reconcile ? " is-complete" : ""));
    const input = el("input", "gw-check");
    input.type = "checkbox";
    input.checked = write?.reconcile ? false : write?.checked ?? Boolean(item.completed);
    input.indeterminate = Boolean(write?.reconcile);
    input.disabled = Boolean(write) || window.__rdCan?.("growth.edit",true)===false;
    input.setAttribute("aria-label", item.title);
    input.addEventListener("change", () => void toggleTask(item, input.checked, input));
    const copy = el("span", "gw-task-label");
    copy.append(el("strong", "", item.title));
    if (info || item.details) copy.append(el("p", "", info || item.details));
    row.append(input, copy);
    return row;
  }
  function taskList(items, infoFn) {
    if (!items.length) return null;
    const list = el("div", "gw-card");
    items.forEach(item => list.append(taskRow(item, infoFn ? infoFn(item) : "")));
    return list;
  }
  const overdue = item => !item.completed && (item.end_on || item.start_on) < renderedOn;
  const filtered = items => items.filter(item => {
    if (statusFilter === "complete") return item.completed;
    if (statusFilter === "open") return !item.completed;
    if (statusFilter === "overdue") return overdue(item);
    return true;
  });
  const sortTasks = (a, b) => a.start_on.localeCompare(b.start_on) || a.sort_order - b.sort_order || a.id.localeCompare(b.id);
  const taskInfo = (item, date) => [date, item.details].filter(Boolean).join(" · ");
  function appendTasks(container, title, items, info) {
    const list = taskList(filtered(items), info);
    if (!list) return false;
    container.append(el("h3", "gw-block-title", title), list);
    return true;
  }
  function showDay(container) {
    const today = renderedOn;
    container.append(sectionTitle("Сегодня · " + prettyDate(today)));
    const due = rows.filter(x => x.kind === "day" && x.start_on === today);
    const backlog = rows.filter(x => overdue(x) && (statusFilter === "overdue" || x.kind === "day"));
    const tasks = statusFilter === "overdue" ? backlog : [...backlog, ...due].sort(sortTasks);
    const visible = filtered(tasks);
    if (visible.length) {
      container.append(taskList(visible, x => overdue(x) ?
        taskInfo(x, "Срок прошёл " + prettyDate(x.end_on || x.start_on)) : x.details));
      if (due.length && statusFilter === "all")
        container.append(el("p", "gw-sub", "Сегодня выполнено " + due.filter(x => x.completed).length + " из " + due.length + " задач"));
    } else {
      const next = statusFilter === "all" && rows.find(x => x.kind === "day" && !x.completed && x.start_on > today);
      container.append(empty(statusFilter === "overdue" ? "Просроченных задач нет" : "Нет задач по выбранному фильтру",
        next ? "Следующая задача — " + prettyDate(next.start_on) + "." : ""));
    }
  }
  function periodSelector(label, back, next) {
    const wrap = el("div", "gw-period-selector");
    const prev = el("button", "", "‹");
    prev.type = "button";
    prev.setAttribute("aria-label", "Предыдущий период");
    prev.addEventListener("click", back);
    const name = el("span", "", label);
    const forward = el("button", "", "›");
    forward.type = "button";
    forward.setAttribute("aria-label", "Следующий период");
    forward.addEventListener("click", next);
    wrap.append(prev, name, forward);
    return wrap;
  }
  function showWeek(container) {
    const start = selectedWeek || weekStart(renderedOn);
    const end = datePlus(start, 6);
    container.append(periodSelector(prettyDate(start) + " — " + prettyDate(end),
      () => { selectedWeek = datePlus(start, -7); render(); },
      () => { selectedWeek = datePlus(start, 7); render(); }));
    const goals = rows.filter(x => x.kind === "week" && x.start_on === start);
    const days = rows.filter(x => x.kind === "day" && x.start_on >= start && x.start_on <= end);
    const hasGoals = appendTasks(container, "Цели недели", goals);
    const hasDays = appendTasks(container, "Задачи по дням", days, x => taskInfo(x, prettyDate(x.start_on)));
    if (!hasGoals && !hasDays) container.append(empty("В этой неделе нет задач по выбранному фильтру"));
  }
  function showMonth(container) {
    const month = selectedMonth || renderedOn.slice(0, 7);
    container.append(periodSelector(prettyMonth(month),
      () => { selectedMonth = monthPlus(month, -1); render(); },
      () => { selectedMonth = monthPlus(month, 1); render(); }));
    const goals = rows.filter(x => x.kind === "month" && x.start_on.slice(0, 7) === month);
    const goalIds = new Set(goals.map(x => x.id));
    const weekly = rows.filter(x => x.kind === "week" && (goalIds.has(x.parent_id) || x.start_on.slice(0, 7) === month));
    const days = rows.filter(x => x.kind === "day" && x.start_on.slice(0, 7) === month);
    const hasGoals = appendTasks(container, "Цели месяца", goals);
    const hasWeeks = appendTasks(container, "Задачи по неделям", weekly,
      x => taskInfo(x, prettyDate(x.start_on) + " — " + prettyDate(x.end_on || x.start_on)));
    const hasDays = appendTasks(container, "Задачи по дням", days, x => taskInfo(x, prettyDate(x.start_on)));
    if (!hasGoals && !hasWeeks && !hasDays) container.append(empty("В этом месяце нет задач по выбранному фильтру"));
  }
  function showYear(container) {
    const year = strategyYear();
    container.append(periodSelector("План на " + year + " год",
      () => { selectedYear = String(Number(year) - 1); render(); },
      () => { selectedYear = String(Number(year) + 1); render(); }));
    const hasGoals = appendTasks(container, "Годовые цели", strategyItems("year", year));
    const months = filtered(strategyItems("month", year));
    if (!months.length) {
      if (!hasGoals) container.append(empty("В этом году нет целей по выбранному фильтру"));
      return;
    }
    const list = el("div", "gw-card");
    months.forEach(item => {
      const button = el("button", "gw-month-row" + (item.completed ? " is-complete" : ""));
      button.type = "button";
      const copy = el("span", "gw-month-copy");
      copy.append(el("strong", "", item.title),
        el("small", "", prettyMonth(item.start_on) + (item.completed ? " · Выполнено" : overdue(item) ? " · Срок прошёл" : "")));
      button.append(copy, el("span", "gw-chevron", "›"));
      button.addEventListener("click", () => {
        selectedMonth = item.start_on.slice(0, 7);
        mode = "month";
        render();
        scrollToTop();
        [...periodButtons].find(tab => tab.dataset.period === "month")?.focus?.({preventScroll: true});
      });
      list.append(button);
    });
    container.append(el("h3", "gw-block-title", "Месячные цели"), list);
  }
  const statusControl = el("label", "gw-status-filter", "Статус задач");
  const statusSelect = el("select");
  for (const [value, label] of [["all", "Все"], ["complete", "Выполненные"], ["open", "Невыполненные"], ["overdue", "Просроченные"]]) {
    const option = el("option", "", label);
    option.value = value;
    statusSelect.append(option);
  }
  statusSelect.addEventListener("change", () => { statusFilter = statusSelect.value; render(); });
  statusControl.append(statusSelect);
  const tools = el("div", "gw-tools");
  const add = el("button", "primary", "Добавить в план");
  add.type = "button";
  add.hidden = window.__rdCan?.("growth.create",true)===false;
  add.addEventListener("click", openEditor);
  const toolRow = el("div", "gw-tool-row");
  toolRow.append(statusControl, add);
  const editorHost = el("div");
  tools.append(toolRow, editorHost);
  $("gwContent").before(tools);

  const creationKinds = { year:"Годовая цель", month:"Цель месяца", week:"Задача недели", day:"Задача дня" };
  const parentKinds = { month:"year", week:"month", day:"week" };
  function dateRange(kind, day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    if (kind === "year") return [day.slice(0, 4) + "-01-01", day.slice(0, 4) + "-12-31"];
    if (kind === "month") return [day.slice(0, 7) + "-01", datePlus(monthPlus(day.slice(0, 7), 1) + "-01", -1)];
    if (kind === "week") {
      const start = weekStart(day);
      return [start, datePlus(start, 6)];
    }
    return [day, day];
  }
  function selectOption(value, label) {
    const option = el("option", "", label);
    option.value = value;
    return option;
  }
  function closeEditor(focus = true) {
    editor = null;
    editorHost.replaceChildren();
    add.hidden = window.__rdCan?.("growth.create",true)===false;
    if (focus) add.focus?.({preventScroll:true});
  }
  function openEditor() {
    if (!ownerId || !rows || editor || window.__rdCan?.("growth.create",true)===false) return;
    const form = el("form", "gw-editor gw-card");
    form.append(el("h3", "", "Добавить в план"));
    const fields = el("fieldset");
    function field(label, node) {
      const wrap = el("label", "gw-editor-field", label);
      wrap.append(node);
      fields.append(wrap);
      return wrap;
    }
    const kind = el("select");
    for (const [value, label] of Object.entries(creationKinds)) kind.append(selectOption(value, label));
    kind.value = mode;
    field("Раздел", kind);
    const date = el("input");
    date.type = "date";
    date.min = "2000-01-01";
    date.max = "9998-12-31";
    date.required = true;
    date.value = mode === "year" ? strategyYear() + "-01-01" : mode === "month" && selectedMonth ?
      selectedMonth + "-01" : mode === "week" && selectedWeek ? selectedWeek : renderedOn;
    field("Дата в выбранном периоде", date);
    const title = el("input");
    title.type = "text";
    title.maxLength = 180;
    title.required = true;
    field("Название", title);
    const details = el("textarea");
    details.rows = 3;
    details.maxLength = 1500;
    field("Описание", details);
    const parent = el("select");
    const parentField = field("Связать с целью или задачей", parent);
    const target = el("input");
    target.type = "number";
    target.min = "0";
    target.max = "999999999999.99";
    target.step = "0.01";
    target.inputMode = "decimal";
    const targetField = field("Цель по чистой прибыли, ₽ в месяц", target);
    const message = el("p", "gw-notice");
    message.setAttribute("role", "status");
    const cancel = el("button", "secondary", "Отмена");
    cancel.type = "button";
    cancel.addEventListener("click", () => closeEditor());
    const save = el("button", "primary", "Сохранить");
    save.type = "submit";
    const actions = el("div", "gw-tool-row");
    actions.append(cancel, save);
    fields.append(actions);
    form.append(fields, message);
    const draft = { pending:false };
    editor = draft;
    function updateOptions() {
      const range = dateRange(kind.value, date.value);
      const previousParent = parent.value;
      const candidates = range ? rows.filter(item => item.kind === parentKinds[kind.value] &&
        item.start_on <= range[1] && item.end_on >= range[0]) : [];
      parent.replaceChildren(selectOption("", "Без связи"), ...candidates.map(item => selectOption(item.id, item.title)));
      parent.value = candidates.some(item => item.id === previousParent) ? previousParent : "";
      parentField.hidden = !candidates.length;
      target.disabled = targetField.hidden = kind.value !== "year";
    }
    kind.addEventListener("change", updateOptions);
    date.addEventListener("change", updateOptions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (draft.pending || editor !== draft || !ownerId) return;
      const label = title.value.trim();
      const range = dateRange(kind.value, date.value);
      if (!label || !range) { message.textContent = "Укажите название и дату."; return; }
      const request = {
        p_kind:kind.value, p_title:label, p_details:details.value.trim(), p_date:date.value,
        p_parent_id:parent.value || null, p_target_rub:!target.disabled && target.value !== "" ? Number(target.value) : null
      };
      const account = generation;
      draft.pending = fields.disabled = true;
      message.textContent = "Сохраняем план…";
      try {
        if (!createIntents) throw new Error("Не удалось подготовить запись.");
        const intent = await createIntents.get(ownerId, request);
        if (account !== generation || editor !== draft) return;
        const record = await dbRequest("rpc/rabota_growth_create_item_v1", "POST", {...request, p_id:intent.requestId});
        if (account !== generation || editor !== draft) return;
        if (record?.id !== intent.requestId || record.owner_id !== ownerId || record.kind !== request.p_kind ||
          record.title !== label || record.start_on !== range[0] || record.end_on !== range[1]) {
          throw new Error("Сервер не подтвердил запись. Повторите сохранение с теми же данными.");
        }
        await createIntents.finish(intent).catch(() => {});
        if (account !== generation || editor !== draft) return;
        read = null;
        rows = [...(rows || []).filter(item => item.id !== record.id), record].sort(sortTasks);
        mode = record.kind;
        statusFilter = "all";
        if (mode === "year") selectedYear = record.start_on.slice(0, 4);
        if (mode === "month") selectedMonth = record.start_on.slice(0, 7);
        if (mode === "day" && record.start_on !== renderedOn) mode = "week";
        if (mode === "week") selectedWeek = weekStart(record.start_on);
        closeEditor();
        notice("Запись добавлена в план.");
        render();
      } catch (error) {
        if (account !== generation || editor !== draft) return;
        if (error?.code === "23505") message.textContent = "В этом периоде уже есть запись с таким названием.";
        else message.textContent = error?.message || "Не удалось сохранить запись.";
      } finally {
        if (editor === draft) draft.pending = fields.disabled = false;
      }
    });
    updateOptions();
    add.hidden = true;
    editorHost.append(form);
    title.focus?.();
  }
  function render() {
    renderedOn = moscowToday();
    const content = $("gwContent");
    content.replaceChildren();
    periodButtons.forEach(button => {
      const active = button.dataset.period === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    drawTarget();
    tools.hidden = !rows;
    statusSelect.value = statusFilter;
    if (!rows) return;
    if (mode === "day") showDay(content);
    if (mode === "week") showWeek(content);
    if (mode === "month") showMonth(content);
    if (mode === "year") showYear(content);
  }
  async function readPlan(pending, owner) {
    const limit = 500;
    const items = [];
    let cursor = "";
    while (true) {
      const page = await dbRequest("rabota_growth_plan?select=id,owner_id,kind,title,details,start_on,end_on,parent_id,sort_order,target_rub,completed,completed_at,updated_at" +
        "&owner_id=eq." + encodeURIComponent(owner) + "&order=id.asc&limit=" + limit +
        (cursor ? "&id=gt." + encodeURIComponent(cursor) : ""), "GET");
      if (read !== pending) return [];
      if (!Array.isArray(page)) throw new Error("Ошибка формата плана.");
      items.push(...page);
      if (page.length < limit) return items.sort(sortTasks);
      const last = page.at(-1)?.id;
      if (!last || last === cursor) throw new Error("Не удалось подтвердить полный список задач.");
      cursor = last;
    }
  }
  function refresh() {
    if (!ownerId) return;
    if (rows && renderedOn !== moscowToday()) render();
    if (read) return read.promise;
    setLoadStatus(rows ? "" : "Загружаем задачи…");
    const pending = {
      completions: new Map(),
      checks: [...pendingTasks].filter(([, write]) => write.reconcile)
    };
    pending.promise = readPlan(pending, ownerId).then(result => {
      if (read !== pending) return;
      const next = result.map(item => {
        const completion = pending.completions.get(item.id);
        return completion && Date.parse(completion.updated_at) >= (Date.parse(item.updated_at) || 0) ? { ...item, ...completion } : item;
      });
      const checked = [];
      for (const [id, write] of pending.checks) {
        if (pendingTasks.get(id) !== write) continue;
        pendingTasks.delete(id);
        checked.push(next.find(item => item.id === id)?.completed === write.checked);
      }
      if (checked.length) notice(checked.every(Boolean) ? "Отметка сохранена." :
        "Состояние задачи обновлено. При необходимости отметьте её снова.");
      if (checked.length || JSON.stringify(rows) !== JSON.stringify(next)) {
        rows = next;
        render();
      }
      setLoadStatus("");
    }).catch(error => {
      if (read !== pending) return;
      if (error?.status === 401 || error?.status === 403 || error?.code === "42501") {
        rows = null;
        pendingTasks.clear();
        notice("");
        render();
      }
      if (rows && pending.checks.length) notice("Отметка не подтверждена. Повторите загрузку для проверки.");
      const message = error instanceof TypeError ? "Проверьте подключение к интернету." : error?.message;
      setLoadStatus("Не удалось обновить план. " + (message || ""), true);
    }).finally(() => {
      if (read === pending) read = null;
    });
    read = pending;
    return pending.promise;
  }
  function reset() {
    generation++;
    ownerId = null;
    rows = null;
    read = null;
    pendingTasks.clear();
    mode = "day";
    selectedMonth = "";
    selectedWeek = "";
    selectedYear = "";
    statusFilter = "all";
    closeEditor(false);
    notice("");
    setLoadStatus("");
    render();
  }
  function open(userId) {
    if (!userId) return;
    if (ownerId !== userId) {
      reset();
      ownerId = userId;
    }
    return refresh();
  }
  periodButtons.forEach(button => {
    button.addEventListener("click", () => {
      mode = button.dataset.period;
      render();
    });
  });
  tools.hidden = true;
  $("gwRetry").addEventListener("click", () => void refresh());
  function canPreview(userId) {
    return Boolean(userId && userId === ownerId && rows && !editor && renderedOn === moscowToday());
  }
  return { open, refresh, reset, canPreview };
};
