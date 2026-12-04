const states = [
  ["todo", "Todo", "#64748b"],
  ["doing", "Doing", "#2563eb"],
  ["review", "Review", "#d97706"],
  ["done", "Done", "#16a34a"],
  ["someday", "Someday", "#8b8fa3"],
];

const find = (id) => document.getElementById(id);
const board = find("board");
const status = find("status");
const project = find("project");
const scope = find("scope");
const search = find("search");
const refresh = find("refresh");
const detail = find("detail");
const detailText = find("detail-text");
const summary = find("summary");
const density = find("density");
const fullBoard = find("full-board");
const collapsedStates = new Set();
let boardLoading = false;
let refreshQueued = false;
let refreshTimer;
let compact = false;
let selectedProject = false;
let updatedAt = null;

let snapshot;
let filters = {};
let boardRequest = 0;
let detailRequest = 0;
let interactive = false;
let ready = false;
let requestId = 0;
const pending = new Map();

function send(message) {
  // The host is the direct parent, including when its iframe has an opaque origin.
  window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
}

function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The host did not respond. Try Refresh."));
    }, 15000);
    pending.set(id, { resolve, reject, timeout });
    send({ id, method, params });
  });
}

window.addEventListener("message", ({ source, data }) => {
  if (source !== window.parent || data?.jsonrpc !== "2.0") return;
  const call = pending.get(data.id);
  if (call) {
    pending.delete(data.id);
    clearTimeout(call.timeout);
    if (data.error) call.reject(new Error(data.error.message));
    else call.resolve(data.result);
  } else if (!interactive && data.method === "ui/notifications/tool-input") {
    const { project, subproject } = data.params?.arguments ?? {};
    filters = { project, subproject };
  } else if (!interactive && data.method === "ui/notifications/tool-result") {
    const received = data.params?._meta?.board;
    if (received) {
      boardRequest++;
      update(received);
      refresh.disabled = false;
    }
  } else if (data.method === "ui/notifications/host-context-changed") {
    applyTheme(data.params);
  }
});

function applyTheme(context) {
  if (context?.theme === "dark" || context?.theme === "light") {
    document.documentElement.style.colorScheme = context.theme;
  }
}

async function callTool(name, args) {
  const result = await request("tools/call", { name, arguments: args });
  if (result.isError) {
    throw new Error(
      result.content?.[0]?.text ?? "using-kanban could not load the data.",
    );
  }
  return result;
}

function update(next) {
  snapshot = next;
  updatedAt = Date.now();
  filters = {
    project: next.project ?? undefined,
    subproject: next.subproject ?? undefined,
  };
  const projects = new Set(next.projects);
  if (next.project) projects.add(next.project);
  project.replaceChildren(
    new Option("All projects", ""),
    ...[...projects].sort().map((name) => new Option(name, name)),
  );
  project.value = next.project ?? "";
  if (
    !selectedProject &&
    !next.project &&
    next.projects.includes(next.workspaceProject)
  ) {
    project.value = next.workspaceProject;
  }
  scope.options[1].textContent = "Agent · " + next.agent;
  status.textContent = next.subproject ? "Direction: " + next.subproject : "";
  render();
}

async function loadBoard() {
  if (boardLoading) {
    refreshQueued = true;
    boardRequest++;
    return;
  }
  boardLoading = true;
  const current = ++boardRequest;
  refresh.disabled = true;
  try {
    const result = await callTool("kanban_board", filters);
    if (current !== boardRequest) return;
    if (!result._meta?.board)
      throw new Error("The server did not return a board preview.");
    update(result._meta.board);
  } catch (error) {
    if (current === boardRequest) {
      project.value = snapshot?.project ?? "";
      status.textContent = error.message;
    }
  } finally {
    boardLoading = false;
    if (current === boardRequest) refresh.disabled = false;
    if (refreshQueued) {
      refreshQueued = false;
      void loadBoard();
    }
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function render() {
  if (!snapshot) return;
  const term = search.value.trim().toLowerCase();
  const visible = snapshot.cards.filter((card) => {
    const matchesScope =
      scope.value === "all" ||
      (scope.value === "agent" && card.assignee === snapshot.agent) ||
      (scope.value === "mine" &&
        snapshot.owner != null &&
        card.assignee === snapshot.owner) ||
      (scope.value === "review" &&
        snapshot.owner != null &&
        card.state === "review" &&
        card.reviewer === snapshot.owner);
    if (project.value && card.project !== project.value) return false;
    const label = [
      "#" + card.id,
      card.title,
      card.project,
      card.subproject,
      card.assignee,
    ]
      .join(" ")
      .toLowerCase();
    return matchesScope && label.includes(term);
  });

  const groups = new Map();
  const visibleById = new Map(visible.map((card) => [card.id, card]));
  for (const [state, label, color] of states) {
    const section = element("section");
    section.style.setProperty("--state", color);
    const heading = element("h2");
    heading.tabIndex = 0;
    heading.setAttribute("role", "button");
    heading.setAttribute("aria-expanded", String(!collapsedStates.has(state)));
    const toggle = () => {
      if (collapsedStates.has(state)) collapsedStates.delete(state);
      else collapsedStates.add(state);
      render();
    };
    heading.addEventListener("click", toggle);
    heading.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });
    const dot = element("span", "dot");
    dot.setAttribute("aria-hidden", "true");
    const count = visible.filter((card) => card.state === state).length;
    heading.append(dot, label, element("span", "count", count));
    const list = element("ul");
    list.hidden = collapsedStates.has(state);
    section.append(heading, list);
    groups.set(state, { section, list });
  }

  const rows = new Map(
    visible.map((card) => {
      const item = element("li");
      const button = element("button", "card");
      button.type = "button";
      button.addEventListener("click", () => showCard(card));
      const meta = [
        card.parent != null &&
        visibleById.get(card.parent)?.state !== card.state
          ? "↳ #" + card.parent
          : null,
        snapshot.project ? null : card.project,
        card.subproject,
        card.assignee,
        card.priority && card.priority !== "normal" ? card.priority : null,
        card.blockedBy?.length ? "blocked" : null,
      ].filter(Boolean);
      button.append(
        element("span", "card-id", "#" + card.id),
        element("span", "", card.title),
        ...(meta.length
          ? [element("span", "card-meta", meta.join(" · "))]
          : []),
      );
      item.append(button);
      return [card.id, { item, children: undefined }];
    }),
  );
  for (const card of visible) {
    const row = rows.get(card.id);
    const parent = rows.get(card.parent);
    if (parent && visibleById.get(card.parent)?.state === card.state) {
      if (!parent.children) {
        parent.children = element("ul");
        parent.item.append(parent.children);
      }
      parent.children.append(row.item);
    } else {
      groups.get(card.state).list.append(row.item);
    }
  }
  board.replaceChildren(...[...groups.values()].map(({ section }) => section));
  summary.textContent =
    visible.length +
    " of " +
    snapshot.cards.length +
    " cards · " +
    visible.filter((card) => card.state === "doing").length +
    " doing · " +
    visible.filter((card) => card.state === "review").length +
    " review" +
    (updatedAt
      ? " · updated " +
        new Date(updatedAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
      : "");
  if (visible.length === 0)
    board.prepend(element("p", "", "No cards match these filters."));
}

async function showCard(card) {
  const current = ++detailRequest;
  find("detail-title").textContent = "#" + card.id + " " + card.title;
  detailText.textContent = "Loading…";
  detail.showModal();
  try {
    const result = await callTool("kanban_show", { id: card.id });
    if (detail.open && current === detailRequest) {
      detailText.textContent = result.content
        .filter(({ type }) => type === "text")
        .map(({ text }) => text)
        .join("\n");
    }
  } catch (error) {
    if (detail.open && current === detailRequest)
      detailText.textContent = error.message;
  }
}

project.addEventListener("change", () => {
  interactive = true;
  selectedProject = true;
  filters = { project: project.value || undefined };
  void loadBoard();
});
refresh.addEventListener("click", () => {
  if (ready) {
    interactive = true;
    void loadBoard();
  } else {
    void connect();
  }
});
density.addEventListener("click", () => {
  compact = !compact;
  document.documentElement.classList.toggle("compact", compact);
  density.textContent = compact ? "Comfortable" : "Compact";
  density.setAttribute("aria-pressed", String(compact));
});
fullBoard.addEventListener("click", async () => {
  fullBoard.disabled = true;
  try {
    const result = await callTool("kanban_web_url", {});
    const url = result.structuredContent?.url;
    if (!url || !/^https?:\/\//i.test(url))
      throw new Error("The server did not return a Web URL.");
    await request("ui/open-link", { url });
  } catch (error) {
    status.textContent = error.message;
  } finally {
    fullBoard.disabled = false;
  }
});
scope.addEventListener("change", render);
search.addEventListener("input", render);

async function connect() {
  refresh.disabled = true;
  try {
    const init = await request("ui/initialize", {
      appInfo: { name: "using-kanban", version: "0.1.0" },
      appCapabilities: {},
      protocolVersion: "2026-01-26",
    });
    ready = true;
    applyTheme(init.hostContext);
    fullBoard.disabled = false;
    send({ method: "ui/notifications/initialized", params: {} });
    new ResizeObserver(() => {
      send({
        method: "ui/notifications/size-changed",
        params: {
          height: Math.ceil(
            document.querySelector("main").getBoundingClientRect().height,
          ),
        },
      });
    }).observe(document.querySelector("main"));
    if (!snapshot) await loadBoard();
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") void loadBoard();
    }, 20_000);
  } catch (error) {
    status.textContent = error.message;
    refresh.disabled = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (ready && document.visibilityState === "visible") void loadBoard();
});
window.addEventListener("pagehide", () => clearInterval(refreshTimer));
void connect();
