const $ = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const backendOrigin = $('meta[name="workflow-api-origin"]').content;
const statusLabels = { current: "现行", archived: "历史", pending: "待确认" };
const answerLabels = { answered: "找到依据", partial: "部分有据", insufficient: "依据不足", conflict: "发现资料冲突", clarification: "需要确认" };
let documents = [];
let statusDocument = null;
let queryGeneration = 0;
let isExampleQuestion = false;
let lastScope = "";
let pendingClarification = null;
let loadingTurn = null;
const prefix = location.pathname.match(/^\/w\/[a-f0-9]{24}(?=\/|$)/)?.[0] || "";
let workspaceInfo = {name: "工作区", can_edit: false, can_create: false};
const checklistKey = `workflow-checklists:${prefix || "/"}`;
const views = {ask: "提问办事", onboarding: "新成员入门", checklist: "办理清单", library: "资料维护"};
let onboardingGeneration = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

async function api(url, options, global = false) {
  const response = await fetch(backendOrigin + (global ? "" : prefix) + url, options);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "请求失败，请稍后重试。");
  }
  return response.json();
}

function jsonOptions(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function showNotice(message, error = false) {
  const notice = $("#notice");
  notice.textContent = message;
  notice.classList.toggle("error", error);
  notice.hidden = false;
}

function stopQuery() {
  queryGeneration += 1;
  loadingTurn?.remove();
  loadingTurn = null;
  $("#ask-form button[type=submit]").disabled = false;
}

function finishClarification() {
  if (!pendingClarification) return;
  for (const button of pendingClarification.choices.querySelectorAll("button")) button.disabled = true;
  pendingClarification = null;
}

function appendTurn(role, content) {
  const thread = $("#chat-thread");
  $("#chat-welcome").hidden = true;
  $("#new-conversation").hidden = false;
  const turn = node("div", "", `chat-turn chat-${role}`);
  turn.append(node("span", role === "user" ? "你" : "助手", "chat-speaker"), content);
  thread.append(turn);
  thread.scrollTop = turn.offsetTop - 12;
  return turn;
}

function invalidateAnswer() {
  stopQuery();
  finishClarification();
  lastScope = "";
  if (!$("#chat-welcome").hidden) return;
  appendTurn("assistant", node("p", "资料已更新。发送问题可查询当前版本。", "muted inline-message"));
}

function setView(view) {
  for (const name of Object.keys(views)) $(`#${name}-view`).hidden = name !== view;
  $("#breadcrumb").textContent = `${workspaceInfo.name} / ${views[view]}`;
  for (const button of all("[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function sourceLink(citation) {
  const details = node("details", "", "citation");
  const location = citation.page ? `第 ${citation.page} 页 · 段落 ${citation.id}` : `段落 ${citation.id}`;
  details.append(node("summary", `${citation.title} · ${citation.version} · ${location}`));
  const body = node("div", "", "citation-body");
  body.append(node("p", `${statusLabels[citation.status]} · 适用场景 ${citation.scope}${citation.owner ? " · " + citation.owner : ""}`, "meta"));
  body.append(node("p", citation.text, "verbatim"));
  const open = node("a", "定位原文 ↗");
  open.href = backendOrigin + citation.url;
  open.target = "_blank";
  open.rel = "noopener";
  body.append(open);
  const download = node("a", "下载原文件");
  download.href = backendOrigin + citation.download;
  body.append(download);
  details.append(body);
  return details;
}

function evidenceOption(option, isTemplate) {
  const block = node("div", "", "option");
  block.append(node("p", option.text, "instruction"));
  for (const citation of option.citations) {
    if (isTemplate && citation.kind === "template") {
      const file = node("a", `下载 ${citation.filename} ↓`, "file-link");
      file.href = backendOrigin + citation.download;
      block.append(file);
    }
    block.append(sourceLink(citation));
  }
  return block;
}

function answerCard(result, projected = false) {
  const card = node("article", "", "answer-card");
  const heading = node("div", "", "answer-heading");
  heading.append(node("span", answerLabels[result.status], `pill ${result.status}`));
  if (result.scope) heading.append(node("span", `${result.scope} · ${result.mode === "history" ? "指定版本或归档资料" : projected ? "模拟发布后" : "现行资料"}`, "meta"));
  card.append(heading, node("p", result.message, "answer-lead"));
  for (const conflict of result.conflicts) {
    const block = node("section", "", "conflict-block");
    block.append(node("h3", conflict.label));
    for (const option of conflict.options) {
      const part = evidenceOption(option, conflict.label === "模板");
      part.prepend(node("p", option.citations.map((citation) => `${citation.title} ${citation.version}（适用场景 ${citation.scope}）`).join("、"), "meta"));
      const conditions = new Map(option.citations.flatMap((citation) => citation.conditions).map((entry) => [entry.url, entry]));
      for (const condition of conditions.values()) {
        const link = node("a", condition.text, "condition-link");
        link.href = backendOrigin + condition.url;
        link.target = "_blank";
        link.rel = "noopener";
        part.append(link);
      }
      block.append(part);
    }
    if (result.owners.length) block.append(node("p", `请确认 · ${result.owners.join("、")}`, "meta"));
    card.append(block);
  }
  if (result.items.length) {
    const list = node("ol", "", "instructions");
    for (const item of result.items) {
      const step = node("li");
      step.append(node("h3", item.label));
      for (const option of item.options) step.append(evidenceOption(option, item.label === "模板"));
      list.append(step);
    }
    card.append(list);
  }
  if (result.missing.length) {
    const missing = node("div", "", "missing");
    missing.append(node("h3", "需要确认"));
    const list = node("ul");
    for (const gap of result.missing) list.append(node("li", gap));
    missing.append(list);
    card.append(missing);
  }
  if (result.related.length) {
    const related = node("section", "", "related");
    related.append(node("h3", "可进一步核对的段落"));
    for (const citation of result.related) related.append(sourceLink(citation));
    card.append(related);
  }
  if (result.model_mode === "assisted") card.append(node("p", "模型辅助检索 · 原文由资料库提供", "meta answer-note"));
  if (result.model_mode === "fallback") card.append(node("p", `已继续离线查询。
${result.model_message}`, "meta answer-note"));
  if (result.has_pending && !projected) card.append(node("p", "该场景的待确认资料未用于此次回答。", "meta answer-note"));
  return card;
}

function actionButton(label, handler) {
  const button = node("button", label, "button secondary small");
  button.type = "button";
  button.onclick = async () => {
    button.disabled = true;
    try {
      await handler(button);
    } catch (error) {
      button.disabled = false;
      showNotice(error.message, true);
    }
  };
  return button;
}

function renderAnswer(result, query, gap = null) {
  const card = answerCard(result);
  lastScope = result.scope || "";
  if (result.status === "clarification") {
    const choices = node("div", "", "clarification-options");
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", "选择要查询的流程");
    for (const scope of result.scope_options) {
      choices.append(actionButton(scope, () => submitQuestion({question: query.question, scope, message: scope})));
    }
    pendingClarification = {question: query.question, options: result.scope_options, choices};
    card.append(choices, node("p", "也可以直接回复流程名称。", "muted"));
  }
  if (workspaceInfo.can_edit && query && !gap && ["insufficient", "partial"].includes(result.status)) {
    card.append(actionButton("提交待补问题", async (button) => {
      await api("/api/gaps", jsonOptions("POST", {question: query.question, scope: result.scope || query.scope}));
      button.textContent = "已提交";
    }));
  }
  if (!gap && result.checklist?.length) {
    card.append(actionButton("保存为办理清单", async () => {
      saveChecklist(query, result);
      setView("checklist");
      renderChecklists();
      await refreshLibrary();
    }));
  }
  if (gap) {
    card.prepend(node("p", "待补问题复查", "meta"));
    if (gap.state === "open" && result.status === "answered") {
      card.append(actionButton("标记为已处理", async (button) => {
        await api(`/api/gaps/${gap.id}`, {method: "PATCH"});
        button.textContent = "已处理";
        await refreshGaps();
      }));
    }
  }
  return card;
}

function renderLibrary() {
  const list = $("#document-list");
  const status = $("#library-filter").value;
  const visible = documents.filter((doc) => !status || doc.status === status);
  $("#document-count").textContent = `${visible.length} 份`;
  list.replaceChildren();
  if (!visible.length) {
    list.append(node("p", documents.length ? "该状态下暂无资料。" : "资料库为空。上传文件或导入模拟资料即可开始。", "empty"));
    return;
  }
  for (const doc of visible) {
    const row = node("article", "", "document-row");
    const mark = node("span", "▤", "document-icon");
    mark.setAttribute("aria-hidden", "true");
    const identity = node("div", "", "document-identity");
    const title = node("a", doc.title, "document-title");
    title.href = `${backendOrigin}${prefix}/documents/${doc.id}`;
    title.target = "_blank";
    title.rel = "noopener";
    identity.append(title, node("p", doc.is_reference ? "普通资料" :
      `${doc.kind === "template" ? "模板" : "流程说明"} · ${doc.family} · ${doc.scope}${doc.owner ? " · " + doc.owner : ""}`, "meta"));
    const version = node("span", doc.is_reference ? "—" : doc.version, "version");
    const badge = node("span", doc.is_reference ? "可查询" : statusLabels[doc.status], `pill ${doc.status}`);
    const control = node("button", doc.status === "pending" ? "设为现行" : (doc.status === "current" ? "归档 / 改状态" : "改状态"), "button secondary small");
    control.type = "button";
    control.setAttribute("aria-label", `${doc.title} ${doc.version} ${control.textContent}`);
    control.onclick = () => openStatus(doc);
    row.append(mark, identity, version, badge);
    const actions = node("div", "", "document-actions");
    if (!doc.is_reference && doc.status === "pending") {
      const preview = node("button", "发布前试问", "button secondary small");
      preview.type = "button";
      preview.setAttribute("aria-label", `${doc.title} ${doc.version} 发布前试问`);
      preview.onclick = () => openPreview(doc);
      actions.append(preview);
    }
    if (workspaceInfo.can_edit && !doc.is_reference) actions.append(control);
    if (actions.hasChildNodes()) row.append(actions);
    list.append(row);
  }
}

async function refreshLibrary() {
  documents = await api("/api/documents");
  const values = [...new Set(documents.filter((doc) => !doc.is_reference).map((doc) => doc.scope))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  $("#scopes").replaceChildren();
  for (const value of values) $("#scopes").append(new Option(value, value));
  $("#demo-panel").hidden = Boolean(prefix);
  renderLibrary();
  if (!$("#onboarding-view").hidden) await refreshOnboarding();
  if (!$("#checklist-view").hidden) renderChecklists();
  if (workspaceInfo.can_edit && !$("#library-view").hidden) await refreshGaps();
}

async function refreshOnboarding(selectedScope = $("#onboarding-scope").value) {
  const generation = ++onboardingGeneration;
  const select = $("#onboarding-scope");
  const container = $("#onboarding-content");
  container.replaceChildren(node("p", "正在读取空间资料…", "muted"));
  try {
    const guide = await api(`/api/onboarding?${new URLSearchParams({scope: selectedScope})}`);
    if (generation !== onboardingGeneration) return;
    select.replaceChildren(new Option("选择场景", ""), ...guide.scopes.map((label) => new Option(label, label)));
    select.value = guide.scope;
    $("#onboarding-scope-control").hidden = guide.scopes.length < 2;

    const grid = node("div", "", "onboarding-grid");
    for (const [title, entries, emptyText] of [
      ["先看这些资料", guide.reading, "此范围暂时没有可用资料。"],
      ["先做这些事", guide.steps, "现有资料未列出明确的起步步骤。"],
      ["按资料联系这些人", guide.contacts, "现有资料未明确联系人或提交对象。"],
    ]) {
      const section = node("section", "", "answer-card");
      section.append(node("h2", title));
      if (!entries.length) section.append(node("p", emptyText, "muted guide-empty"));
      for (const entry of entries) {
        const block = node("div", "", "guide-entry");
        block.append(node("p", entry.text, "guide-excerpt verbatim"), sourceLink(entry));
        section.append(block);
      }
      grid.append(section);
    }
    container.replaceChildren();
    if (guide.choose_scope) {
      container.append(node("p", "空间有多个适用场景。选择场景后可查看对应的现行流程资料。", "notice"));
    }
    container.append(grid);
    for (const conflict of guide.conflicts) {
      const block = node("section", "", "conflict-block");
      block.append(node("h3", `${conflict.label}的规定有差异，请核对原文`));
      for (const option of conflict.options) block.append(evidenceOption(option, false));
      container.append(block);
    }
  } catch (error) {
    if (generation === onboardingGeneration) container.replaceChildren(node("p", error.message, "form-error"));
  }
}

$("#onboarding-scope").onchange = () => refreshOnboarding();

function readChecklists() {
  try {
    const lists = JSON.parse(localStorage.getItem(checklistKey) || "[]");
    return Array.isArray(lists) ? lists : [];
  } catch {
    return [];
  }
}

function writeChecklists(lists) {
  try {
    localStorage.setItem(checklistKey, JSON.stringify(lists));
  } catch {
    throw new Error("当前浏览器无法保存清单。请检查浏览器的站点存储设置。");
  }
}

function saveChecklist(query, result) {
  const scope = result.scope || query.scope;
  const key = JSON.stringify([query.question.trim(), scope]);
  const lists = readChecklists();
  const prior = lists.find((list) => list.key === key);
  const previous = new Map((prior?.items || []).map((item) => [item.key, item.done]));
  const items = result.checklist.map((item) => {
    const citations = item.citations.map(({document_id, title, version, url}) => ({
      document_id, title, version, url,
    }));
    const taskKey = JSON.stringify([item.label, item.text, citations.map(({url, version}) => [url, version])]);
    return {key: taskKey, label: item.label, text: item.text, citations, done: previous.get(taskKey) || false};
  });
  writeChecklists([{key, question: query.question.trim(), scope, items}, ...lists.filter((list) => list.key !== key)]);
}

function renderChecklists() {
  const container = $("#checklist-content");
  const lists = readChecklists();
  const currentDocs = new Map(documents.map((doc) => [doc.id, doc]));
  container.replaceChildren();
  if (!lists.length) {
    container.append(node("p", "还没有保存的清单。查询现行流程后，点击「保存为办理清单」。", "empty library-card"));
    return;
  }

  for (const list of lists) {
    const card = node("article", "", "answer-card checklist-card");
    const completed = node("p", "", "meta");
    const updateCount = () => {
      completed.textContent = `已完成 ${list.items.filter((item) => item.done).length} / ${list.items.length}`;
    };
    updateCount();
    card.append(node("h2", list.question), completed);
    const tasks = node("ul", "", "checklist-items");
    for (const item of list.items) {
      const task = node("li");
      const label = node("label", "", "checklist-task");
      const checkbox = node("input");
      checkbox.type = "checkbox";
      checkbox.checked = item.done;
      checkbox.onchange = () => {
        item.done = checkbox.checked;
        try {
          const latest = readChecklists();
          const storedTask = latest.find((entry) => entry.key === list.key)?.items.find((entry) => entry.key === item.key);
          if (!storedTask) throw new Error("这项清单已在另一页面更新。");
          storedTask.done = item.done;
          writeChecklists(latest);
          updateCount();
        } catch (error) {
          item.done = !checkbox.checked;
          checkbox.checked = item.done;
          showNotice(error.message, true);
        }
      };
      label.append(checkbox, node("span", `${item.label} · ${item.text}`, "verbatim"));
      task.append(label);
      const refs = node("div", "", "checklist-references");
      let stale = false;
      for (const ref of item.citations) {
        const doc = currentDocs.get(ref.document_id);
        stale ||= !doc || doc.status !== "current" || doc.version !== ref.version;
        const link = node("a", `${ref.title} · ${ref.version}`);
        link.href = backendOrigin + ref.url;
        link.rel = "noopener";
        link.target = "_blank";
        refs.append(link);
      }
      if (stale) refs.append(node("span", "引用已变更，请复查", "pill pending"));
      task.append(refs);
      tasks.append(task);
    }
    card.append(tasks);
    const controls = node("div", "", "checklist-actions");
    controls.append(actionButton("用现行资料重新查询", (button) => {
      setView("ask");
      submitQuestion({question: list.question, scope: documents.some((doc) => doc.scope === list.scope) ? list.scope : ""});
      button.disabled = false;
    }), actionButton("移除清单", () => {
      writeChecklists(readChecklists().filter((entry) => entry.key !== list.key));
      renderChecklists();
    }));
    card.append(controls);
    container.append(card);
  }
}

window.addEventListener("storage", (event) => {
  if (event.key === checklistKey && !$("#checklist-view").hidden) renderChecklists();
});

async function refreshGaps() {
  const list = $("#gap-list");
  const gaps = await api("/api/gaps");
  const open = gaps.filter((gap) => gap.state === "open").length;
  $("#gap-count").textContent = `${open} 待处理`;
  $("#gap-panel").hidden = false;
  list.replaceChildren();
  if (!gaps.length) list.append(node("p", "暂无待补问题。成员可从依据不足的回答里提交问题。", "empty"));
  for (const gap of gaps) {
    const row = node("article", "", "gap-row");
    const identity = node("div");
    identity.append(node("p", gap.question, "document-title"));
    if (gap.scope) identity.append(node("p", gap.scope, "meta"));
    const status = node("span", gap.state === "open" ? "待处理" : "已处理",
      `pill ${gap.state === "open" ? "pending" : "current"}`);
    const recheck = actionButton("用现行资料复查", async (button) => {
      stopQuery();
      finishClarification();
      const generation = queryGeneration;
      const data = await api(`/api/gaps/${gap.id}/recheck`, {method: "POST"});
      button.disabled = false;
      if (generation !== queryGeneration) return;
      isExampleQuestion = false;
      setView("ask");
      appendTurn("user", node("p", gap.question, "chat-bubble"));
      appendTurn("assistant", renderAnswer(data.answer, gap, data.gap));
    });
    row.append(identity, status, recheck);
    list.append(row);
  }
}

let previewDocument = null;
const previewDialog = $("#preview-dialog");
function openPreview(doc) {
  previewDocument = doc;
  $("#preview-document").textContent = `${doc.title} ${doc.version} · ${doc.scope}`;
  $("#preview-question").value = normalizeDemoQuestion(doc);
  $("#preview-error").hidden = true;
  $("#preview-result").replaceChildren();
  previewDialog.showModal();
}

function normalizeDemoQuestion(doc) {
  if (doc.filename === "上线提审与验收单-v3.md") {
    return "AI 搜索上线用哪个评测集和验收清单？";
  }
  return "";
}

function previewComparison(result) {
  const getText = (answer) => JSON.stringify([answer.status, answer.missing,
    ...[...answer.items, ...answer.conflicts].map((item) => [item.label, item.options.map((option) => option.text)])]);
  const getSources = (answer) => JSON.stringify([...answer.items, ...answer.conflicts].flatMap(
    (item) => item.options.flatMap((option) => option.citations.map((reference) => reference.url))));
  const summary = getText(result.before) !== getText(result.after) ? "发布后，这个问题的回答会变化。" :
    (getSources(result.before) !== getSources(result.after) ? "回答文字一致，引用资料会变化。" : "此问题的回答和引用一致。");
  const comparison = node("div", "", "preview-comparison");
  for (const [label, answer, projected] of [["今天的回答", result.before, false], ["模拟发布后的回答", result.after, true]]) {
    const column = node("section");
    column.append(node("h3", label), answerCard(answer, projected));
    comparison.append(column);
  }
  $("#preview-result").replaceChildren(node("p", summary, "preview-summary"), comparison);
}

$("#close-preview").onclick = () => previewDialog.close();
$("#preview-question").oninput = () => $("#preview-result").replaceChildren();
$("#preview-form").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.submitter;
  const doc = previewDocument;
  const question = $("#preview-question").value;
  const errorNode = $("#preview-error");
  button.disabled = true;
  errorNode.hidden = true;
  $("#preview-result").replaceChildren();
  try {
    const result = await api(`/api/documents/${doc.id}/preview`, jsonOptions("POST", {question}));
    if (previewDialog.open && doc === previewDocument && question === $("#preview-question").value) previewComparison(result);
  } catch (error) {
    errorNode.textContent = error.message;
    errorNode.hidden = false;
  } finally {
    button.disabled = false;
  }
};

function updateStatusDetail() {
  const target = $("#status-value").value;
  const current = documents.find((doc) => doc.id !== statusDocument.id && doc.status === "current"
    && doc.family.toLowerCase() === statusDocument.family.toLowerCase());
  $("#status-detail").textContent = target === "current"
    ? (current ? `保存时会同时归档 ${current.title} ${current.version}。` : "保存后，查询将使用此版本。")
    : "保存后，现行查询将不再使用此版本。";
}

function openStatus(document) {
  statusDocument = document;
  $("#status-summary").textContent = `${document.title} ${document.version} · ${document.scope}`;
  $("#status-value").value = document.status === "current" ? "archived" : "current";
  $("#status-error").hidden = true;
  updateStatusDetail();
  $("#status-dialog").showModal();
}

for (const button of all("[data-view]")) button.onclick = () => {
  setView(button.dataset.view);
  refreshLibrary().catch((error) => showNotice(error.message, true));
};
$("#library-filter").onchange = renderLibrary;
function editQuestion() {
  isExampleQuestion = false;
}

$("#question").oninput = editQuestion;
$("#new-conversation").onclick = () => {
  stopQuery();
  finishClarification();
  lastScope = "";
  isExampleQuestion = false;
  for (const turn of all("#chat-thread .chat-turn")) turn.remove();
  $("#chat-welcome").hidden = false;
  $("#new-conversation").hidden = true;
  $("#question").value = "";
  $("#question").focus();
};

async function submitQuestion({question = $("#question").value.trim(), scope = "", contextScope = "", message = question, save = false} = {}) {
  if (!question) return;
  stopQuery();
  finishClarification();
  lastScope = "";
  isExampleQuestion = false;
  const generation = queryGeneration;
  const button = $("#ask-form button[type=submit]");
  button.disabled = true;
  $("#question").value = "";
  $("#question").focus({preventScroll: true});
  appendTurn("user", node("p", message, "chat-bubble"));
  const waiting = node("p", "正在查询团队资料…", "muted inline-message");
  const turn = appendTurn("assistant", waiting);
  loadingTurn = turn;
  try {
    const query = {question, scope, context_scope: contextScope};
    const result = await api("/api/ask", jsonOptions("POST", query));
    if (generation !== queryGeneration) return;
    const thread = $("#chat-thread");
    const following = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 24;
    waiting.replaceWith(renderAnswer(result, query));
    if (following) thread.scrollTop = turn.offsetTop - 12;
    if (save && result.checklist.length) {
      saveChecklist(query, result);
      setView("checklist");
      renderChecklists();
      $("#checklist-heading").scrollIntoView({block: "nearest"});
    }
  } catch (error) {
    if (generation === queryGeneration) {
      turn.replaceChildren(node("span", "助手", "chat-speaker"), node("p", error.message, "form-error inline-message"));
    }
  } finally {
    if (generation === queryGeneration) {
      loadingTurn = null;
      button.disabled = false;
    }
  }
}

$("#ask-form").onsubmit = (event) => {
  event.preventDefault();
  const message = $("#question").value.trim();
  const normalized = (text) => text.replace(/[\s，。！？,.!?]/g, "").toLowerCase();
  const reply = normalized(message).replace(/^(?:我想查|我问的是|我说的是|就是|是)/, "");
  const scope = !isExampleQuestion && pendingClarification?.options.find((option) => normalized(option) === reply);
  if (scope) {
    submitQuestion({question: pendingClarification.question, scope, message});
    return;
  }
  const contextScope = !isExampleQuestion && /^(?:那|接着|然后|刚才|上面|这份|这个流程|它|还要|还有)/.test(message) ? lastScope : "";
  submitQuestion({question: message, contextScope});
};

$("#question").onkeydown = (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!$("#ask-form button[type=submit]").disabled) $("#ask-form").requestSubmit();
};

const exampleFixtures = {
  release: {scope: "AI 搜索上线", filename: "上线提审与验收单-v3.md"},
  course: {scope: "课程小组", filename: "课程小组协作说明.md"},
};
const exampleStatus = $("#example-status");

async function runExample(caseName, action) {
  const buttons = all("#demo-panel .examples button");
  for (const button of buttons) button.disabled = true;
  exampleStatus.hidden = true;
  const fixture = exampleFixtures[caseName];
  const findFixture = () => documents.find((doc) => doc.filename === fixture.filename && doc.scope === fixture.scope);
  try {
    if (!findFixture() && workspaceInfo.can_edit) {
      exampleStatus.textContent = "正在载入模拟资料…";
      exampleStatus.hidden = false;
      await api("/api/demo", {method: "POST"});
      await refreshLibrary();
    }
    if ($("[data-demo-case][aria-pressed=true]").dataset.demoCase !== caseName) return;
    const doc = findFixture();
    if (!doc) throw new Error("暂时无法加载该示例的模拟资料。");
    exampleStatus.hidden = true;
    await action(doc);
  } catch (error) {
    exampleStatus.textContent = error.message;
    exampleStatus.hidden = false;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

for (const tab of all("[data-demo-case]")) tab.onclick = () => {
  if (tab.getAttribute("aria-pressed") === "true") return;
  if (isExampleQuestion) {
    $("#question").value = "";
    editQuestion();
  }
  for (const option of all("[data-demo-case]")) {
    option.setAttribute("aria-pressed", String(option === tab));
    document.getElementById(option.getAttribute("aria-controls")).hidden = option !== tab;
  }
  exampleStatus.hidden = true;
};

function fillExampleQuestion(question) {
  isExampleQuestion = true;
  $("#question").value = question;
}

for (const button of all("[data-question]")) button.onclick = () => {
  const caseName = button.closest("#course-examples") ? "course" : "release";
  runExample(caseName, () => {
    fillExampleQuestion(button.dataset.question);
    $("#question").focus();
  });
};

$("#example-checklist").onclick = () => runExample("release", () => {
  fillExampleQuestion($("#current-example").dataset.question);
  return submitQuestion({save: true});
});
$("#example-preview").onclick = () => runExample("release", (doc) => {
  if (doc.status === "current") throw new Error("v3 已经生效。你可以查询现行流程查看新版，或在「资料维护」试问历史版本。");
  openPreview(doc);
  $("#preview-form").requestSubmit($("#preview-form button[type=submit]"));
});
$("#example-onboarding").onclick = () => runExample("course", () => {
  setView("onboarding");
  $("#onboarding-heading").scrollIntoView({block: "nearest"});
  return refreshOnboarding(exampleFixtures.course.scope);
});

$("#demo").onclick = async () => {
  const button = $("#demo");
  button.disabled = true;
  try {
    const { added } = await api("/api/demo", { method: "POST" });
    if (added) invalidateAnswer();
    await refreshLibrary();
    showNotice(added ? `已导入 ${added} 份模拟资料。` : "模拟资料已在资料库中。");
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    button.disabled = false;
  }
};

const uploadForm = $("#upload-form");
const uploadDialog = $("#upload-dialog");
const uploadSelection = $("#upload-selection");
const uploadError = $("#upload-error");
const stopUpload = $("#stop-upload");
let uploadActive = false;
let uploadStopped = false;

function selectedUploadFiles() {
  const {file, folder} = uploadForm.elements;
  return [...(file.disabled ? folder.files : file.files)];
}

function syncUploadMode() {
  const versioned = $("#upload-kind").value === "versioned";
  const folderMode = !versioned && $("#upload-source").value === "folder";
  const {file, folder, title} = uploadForm.elements;
  if (versioned && file.files.length > 1) file.value = "";
  file.multiple = !versioned;
  file.disabled = folderMode;
  folder.disabled = !folderMode;
  file.required = !folderMode;
  folder.required = folderMode;
  $("#upload-source-control").hidden = versioned;
  $("#upload-files-control").hidden = folderMode;
  $("#upload-folder-control").hidden = !folderMode;
  const count = selectedUploadFiles().length;
  $("#upload-title-control").hidden = !versioned && (folderMode || count > 1);
  const fields = $("#version-fields");
  fields.hidden = !versioned;
  fields.disabled = !versioned;
  title.required = versioned;
  title.placeholder = versioned ? "例如 上线提审与验收单" : "选填，默认使用文件名";
  uploadSelection.textContent = count ? `已选择 ${count} 份文件。` : "";
  uploadSelection.hidden = count === 0;
}

$("#upload-kind").onchange = syncUploadMode;
$("#upload-source").onchange = syncUploadMode;
uploadForm.elements.file.onchange = syncUploadMode;
uploadForm.elements.folder.onchange = syncUploadMode;
$("#upload").onclick = () => {
  syncUploadMode();
  uploadError.hidden = true;
  uploadDialog.showModal();
};
$("#close-upload").onclick = () => uploadDialog.close();
uploadDialog.addEventListener("cancel", (event) => {
  if (uploadActive) event.preventDefault();
});
stopUpload.onclick = () => {
  uploadStopped = true;
  stopUpload.disabled = true;
  uploadSelection.textContent = "正在完成当前文件，之后停止上传。";
};

uploadForm.onsubmit = async (event) => {
  event.preventDefault();
  if (uploadActive) return;
  uploadError.hidden = true;
  const selection = selectedUploadFiles();
  const extensions = uploadForm.elements.file.accept.split(",");
  const label = (file) => file.webkitRelativePath || file.name;
  const limits = workspaceInfo.upload_limits || {};
  const notes = [];
  const supported = selection.filter((file) => extensions.some((ext) => file.name.toLowerCase().endsWith(ext)));
  if (supported.length !== selection.length) notes.push(`跳过 ${selection.length - supported.length} 份格式不支持的文件。`);
  const ready = supported.filter((file) => {
    if (!file.size || file.size > (limits.file_bytes || 5 * 1024 * 1024)) {
      notes.push(`${label(file)}：文件为空或超出单份大小上限。`);
      return false;
    }
    return true;
  });
  const slots = Math.max(0, (limits.count ?? Infinity) - documents.length);
  const queue = ready.slice(0, slots);
  if (queue.length < ready.length) notes.push(`剩余可传 ${slots} 份，已跳过超额的 ${ready.length - queue.length} 份。`);
  if (!queue.length) {
    uploadError.textContent = notes.join("\n") || "请选择要上传的资料。";
    uploadError.hidden = false;
    return;
  }

  const versioned = $("#upload-kind").value === "versioned";
  const metadata = new FormData(uploadForm);
  const hasCustomTitle = !$("#upload-title-control").hidden;
  const controls = all("#upload-form input, #upload-form select, #upload-form button")
    .filter((control) => control !== stopUpload && !control.disabled);
  for (const control of controls) control.disabled = true;
  uploadActive = true;
  uploadStopped = false;
  stopUpload.hidden = queue.length < 2;
  stopUpload.disabled = false;
  uploadSelection.hidden = false;
  let saved = 0;
  let processed = 0;
  try {
    for (const file of queue) {
      if (uploadStopped) break;
      uploadSelection.textContent = `正在上传 ${++processed} / ${queue.length}：${label(file)}`;
      const data = versioned ? metadata : new FormData();
      data.set("file", file);
      if (!versioned) {
        data.set("reference", "1");
        const title = hasCustomTitle ? metadata.get("title") : file.webkitRelativePath.slice(-120);
        if (title) data.set("title", title);
      }
      try {
        await api("/api/documents", {method: "POST", body: data});
        saved += 1;
      } catch (error) {
        notes.push(`${label(file)}：${error.message}`);
      }
    }
    if (saved) {
      invalidateAnswer();
      if (workspaceInfo.trial) setView("ask");
      await refreshLibrary().catch((error) => notes.push(error.message));
      showNotice(`已保存 ${saved} 份资料，可以在对话里提问。`);
    }
  } finally {
    for (const control of controls) control.disabled = false;
    uploadActive = false;
    stopUpload.hidden = true;
    if (uploadStopped) notes.push(`已停止，${queue.length - processed} 份文件未上传。`);
    if (saved) uploadForm.reset();
    syncUploadMode();
  }
  if (notes.length) {
    uploadError.textContent = [`已保存 ${saved} 份资料。`, ...notes].join("\n");
    uploadError.hidden = false;
  } else {
    uploadDialog.close();
  }
};

$("#status-value").onchange = updateStatusDetail;
$("#close-status").onclick = () => $("#status-dialog").close();
$("#status-form").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  $("#status-error").hidden = true;
  let archived;
  try {
    ({ archived } = await api(`/api/documents/${statusDocument.id}`, jsonOptions("PATCH", { status: $("#status-value").value })));
    $("#status-dialog").close();
    invalidateAnswer();
  } catch (error) {
    $("#status-error").textContent = error.message;
    $("#status-error").hidden = false;
    button.disabled = false;
    return;
  }
  button.disabled = false;
  try {
    await refreshLibrary();
    showNotice(archived ? "已发布现行版本，旧版已归档。" : "资料状态已更新。");
  } catch (error) {
    showNotice(error.message, true);
  }
};

const modelForm = $("#model-form");
const modelDialog = $("#model-dialog");
let modelPresets = {};

function updateModelOptions(protocol) {
  const preset = modelPresets[protocol];
  $("#model-options").replaceChildren(...(preset?.models || []).map((name) => new Option(name, name)));
  return preset;
}

modelForm.elements.protocol.onchange = (event) => {
  const preset = updateModelOptions(event.target.value);
  if (preset) {
    modelForm.elements.base_url.value = preset.base_url;
    modelForm.elements.model.value = preset.model;
  }
  modelForm.elements.api_key.value = "";
  $("#model-error").hidden = true;
};

function setModelStatus(config) {
  modelPresets = config.presets || {};
  $("#model-settings").textContent = config.enabled ? "模型已启用" : "模型设置";
  $("#model-state").textContent = config.enabled ? `已启用 ${config.model}` : "当前使用本地离线检索。";
  $("#disable-model").hidden = !config.enabled;
}


$("#model-settings").onclick = async () => {
  try {
    const config = await api("/api/model");
    setModelStatus(config);
    $("#model-error").hidden = true;
    for (const field of ["protocol", "base_url", "model"]) modelForm.elements[field].value = config[field];
    updateModelOptions(config.protocol);
    modelDialog.showModal();
  } catch (error) {
    showNotice(error.message, true);
  }
};

$("#close-model").onclick = () => modelDialog.close();
modelDialog.addEventListener("close", () => { modelForm.elements.api_key.value = ""; });

async function changeModel(data, button) {
  const original = button.textContent;
  const controls = [...modelForm.querySelectorAll("button")];
  for (const control of controls) control.disabled = true;
  button.textContent = data.enabled === false ? "正在关闭…" : "正在测试连接…";
  $("#model-error").hidden = true;
  try {
    const config = await api("/api/model", jsonOptions("POST", data));
    setModelStatus(config);
    modelDialog.close();
    stopQuery();
    showNotice(config.enabled ? `已连接 ${config.model}。可以用示例或自己的问题查询。` : "已切换到离线查询。");
  } catch (error) {
    $("#model-error").textContent = error.message;
    $("#model-error").hidden = false;
  } finally {
    for (const control of controls) control.disabled = false;
    button.textContent = original;
  }
}

modelForm.onsubmit = (event) => {
  event.preventDefault();
  changeModel(Object.fromEntries(new FormData(modelForm)), event.submitter);
};
$("#disable-model").onclick = (event) => changeModel({enabled: false}, event.currentTarget);

const spaceDialog = $("#space-dialog");
const spacesForm = $("#space-form");

function visitedSpaces() {
  try {
    return JSON.parse(localStorage.getItem("workflow-spaces") || "[]");
  } catch {
    return [];
  }
}

function renderSpaces() {
  const list = $("#space-links");
  list.replaceChildren();
  for (const entry of [{name: "主工作区", url: "/"}, ...visitedSpaces()]) {
    if (entry.url !== "/" && !/^\/w\/[a-f0-9]{24}\/$/.test(entry.url)) continue;
    const link = node("a", entry.name, "space-link");
    link.href = entry.url;
    if (entry.url === (prefix + "/")) link.setAttribute("aria-current", "page");
    list.append(link);
  }
}

$("#open-spaces").onclick = () => {
  renderSpaces();
  $("#space-error").hidden = true;
  spaceDialog.showModal();
};
$("#close-spaces").onclick = () => spaceDialog.close();
$("#copy-invite").onclick = async (event) => {
  const button = event.currentTarget;
  const input = $("#invite-url");
  try {
    await navigator.clipboard.writeText(input.value);
    button.textContent = "已复制";
  } catch {
    input.select();
  }
};
spacesForm.onsubmit = async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  $("#space-error").hidden = true;
  try {
    const space = await api("/api/spaces", jsonOptions("POST", {name: spacesForm.elements.name.value}), true);
    const invite = new URL(space.invite, location.origin).href;
    $("#invite-url").value = invite;
    $("#enter-space").href = invite;
    $("#copy-invite").textContent = "复制链接";
    $("#space-invite").hidden = false;
    spacesForm.elements.name.value = "";
  } catch (error) {
    $("#space-error").textContent = error.message;
    $("#space-error").hidden = false;
  } finally {
    button.disabled = false;
  }
};

async function loadWorkspaceInfo() {
  if (!backendOrigin) return api("/api/workspace");
  const status = $("#workspace-access");
  status.textContent = "正在连接演示服务，首次打开可能需要约一分钟。";
  status.hidden = false;
  try {
    for (let attempt = 0; attempt < 13; attempt += 1) {
      try {
        return await api("/api/workspace", {signal: AbortSignal.timeout(5000)});
      } catch (error) {
        if (attempt === 12) throw new Error("演示服务暂时连不上，请稍后刷新。", {cause: error});
        await new Promise((resolve) => setTimeout(resolve, 4000));
      }
    }
  } finally {
    status.hidden = true;
  }
}

async function initializeWorkspace() {
  try {
    const token = new URLSearchParams(location.hash.slice(1)).get("join");
    if (prefix && token) {
      history.replaceState(null, "", location.pathname);
      await api("/api/join", jsonOptions("POST", {token}));
    }
    workspaceInfo = await loadWorkspaceInfo();
    $("#workspace-name").textContent = workspaceInfo.name;
    const trialLauncher = $("#trial-launch");
    trialLauncher.action = backendOrigin + "/try";
    trialLauncher.hidden = !(workspaceInfo.hosted && !prefix);
    if (prefix) {
      $("#question").placeholder = "例如，小组展示时间有多长？";
      const url = prefix + "/";
      const recent = visitedSpaces().filter((entry) => entry.url !== url);
      localStorage.setItem("workflow-spaces", JSON.stringify([{name: workspaceInfo.name, url}, ...recent].slice(0, 10)));
    }
    $("#open-spaces").hidden = workspaceInfo.trial || !(prefix || workspaceInfo.can_create);
    $("#space-create").hidden = !workspaceInfo.can_create;
    $("#model-settings").hidden = !workspaceInfo.model_settings;
    $("#demo").hidden = !workspaceInfo.can_edit || Boolean(prefix);
    $("#upload").hidden = !workspaceInfo.can_edit;
    if (workspaceInfo.trial) {
      $("#trial-note").hidden = false;
      $("#upload-trial-note").hidden = false;
      $("#upload-kind-control").hidden = true;
      $("#upload-formats").textContent = "支持文字 PDF、DOCX、Markdown 和 TXT。最多 10 份，每份最大 2 MB，总计 8 MB。";
    }
    if (workspaceInfo.model_settings) api("/api/model").then(setModelStatus).catch(() => {});
    setView("ask");
    await refreshLibrary();
    if (workspaceInfo.trial && location.hash === "#upload") {
      history.replaceState(null, "", location.pathname);
      setView("library");
      $("#upload").click();
    }
  } catch (error) {
    for (const name of Object.keys(views)) $(`#${name}-view`).hidden = true;
    for (const button of all("[data-view], #demo, #model-settings")) button.hidden = true;
    $("#workspace-access").textContent = error.message;
    $("#workspace-access").hidden = false;
  }
}
initializeWorkspace();
