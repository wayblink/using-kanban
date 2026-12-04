import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

class Node {
  children: Node[] = [];
  textContent = "";
  className = "";
  value = "";
  options = Array.from({ length: 4 }, () => ({ textContent: "" }));
  style = { setProperty() {} };
  listeners = new Map<string, () => void>();
  append(...children: (Node | string)[]) {
    this.children.push(
      ...children.map((child) =>
        typeof child === "string"
          ? Object.assign(new Node(), { textContent: child })
          : child,
      ),
    );
  }
  prepend(child: Node) {
    this.children.unshift(child);
  }
  replaceChildren(...children: Node[]) {
    this.children = children;
  }
  setAttribute() {}
  addEventListener(event: string, handler: () => void) {
    this.listeners.set(event, handler);
  }
}

function render(cards: object[]) {
  const elements = new Map<string, Node>();
  const documentListeners: string[] = [];
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Node());
    return elements.get(id)!;
  };
  get("scope").value = "all";
  const source = readFileSync(
    new URL("../app/board.js", import.meta.url),
    "utf8",
  );
  runInNewContext(source + "\nupdate(input);", {
    input: { cards, projects: ["repo"], project: "repo", agent: "codex" },
    document: {
      getElementById: get,
      createElement: () => new Node(),
      addEventListener(event: string) {
        documentListeners.push(event);
      },
    },
    window: { parent: { postMessage() {} }, addEventListener() {} },
    Option: class extends Node {
      constructor(text: string) {
        super();
        this.textContent = text;
      }
    },
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    ResizeObserver: class {
      observe() {}
    },
  });
  return { get, documentListeners };
}

const card = (id: number, state: string, parent: number | null = null) => ({
  id,
  state,
  parent,
  title: "Task " + id,
  project: "repo",
  assignee: "codex",
});

function rows(node: Node): Node[] {
  return node.children.flatMap((child) =>
    child.className === "card" ? [child] : rows(child),
  );
}

describe("Codex board grouping", () => {
  it("counts and displays each cross-state child in its own state exactly once", () => {
    const { get } = render([
      card(54, "doing"),
      card(58, "todo", 54),
      card(59, "todo", 54),
      card(60, "todo", 54),
      card(57, "doing", 54),
      card(55, "done", 54),
      card(56, "done", 54),
    ]);
    const sections = get("board").children;
    for (const section of sections) {
      const count = section.children[0]!.children.find(
        (node) => node.className === "count",
      );
      expect(rows(section).length).toBe(Number(count?.textContent));
    }
    expect(
      rows(sections[0]!).map((row) => row.children[0]!.textContent),
    ).toEqual(["#58", "#59", "#60"]);
    expect(
      rows(sections[1]!).map((row) => row.children[0]!.textContent),
    ).toEqual(["#54", "#57"]);
    expect(
      rows(sections[3]!).map((row) => row.children[0]!.textContent),
    ).toEqual(["#55", "#56"]);
    expect(rows(get("board"))).toHaveLength(7);
  });

  it("keeps same-state descendants nested and shows a parent link across states", () => {
    const { get } = render([
      card(1, "doing"),
      card(2, "doing", 1),
      card(3, "todo", 2),
    ]);
    const doing = get("board").children[1]!.children[1]!;
    expect(doing.children).toHaveLength(1);
    expect(rows(doing.children[0]!)).toHaveLength(2);
    const todo = rows(get("board").children[0]!)[0]!;
    expect(todo.children.at(-1)?.textContent).toContain("#2");
  });

  it("keeps matching children visible when search filters out their parent", () => {
    const { get } = render([card(1, "doing"), card(2, "doing", 1)]);
    get("search").value = "Task 2";
    get("search").listeners.get("input")!();
    const doing = get("board").children[1]!;
    expect(rows(doing)).toHaveLength(1);
    expect(rows(doing)[0]!.children[0]!.textContent).toBe("#2");
  });
});

describe("Codex sidebar lifecycle", () => {
  it("keeps one visibility listener when retrying initialization", () => {
    const { get, documentListeners } = render([]);
    get("refresh").listeners.get("click")!();
    get("refresh").listeners.get("click")!();
    expect(
      documentListeners.filter((name) => name === "visibilitychange"),
    ).toHaveLength(1);
  });
});
