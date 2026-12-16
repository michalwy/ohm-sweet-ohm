// The shared runtime of OSO's MCP App views (#355, ADR 0033), inlined into every view's page after
// the MCP Apps SDK (`viewDocument.ts`) and before the view's own script. It is plain browser
// JavaScript with no imports, so it runs inline in the host's sandbox and, for the pure helpers, in
// the unit tests (`tests/unit/mcpAppRuntime.test.ts`).
//
// What every view shares, so the next views (#356) only describe their data:
// - `connect`: the host connection, the host's theme, colours and fonts, the tool's input and
//   result, and tool calls that keep the call's `workspace` argument;
// - `renderTable`: a sortable table of records, with a link that opens a record in the app;
// - `compareValues`, `sortRows`, `filterRows`: sorting and filtering, numbers sent as decimal
//   strings sorted as numbers;
// - `resultError`: the message of a tool's error result.
//
// A view reads the result it is given and calls only the tools a host lets it call, as the
// connection's caller, in the call's workspace (`views.ts`). Views are read-only unless their issue
// records otherwise (the design shortage view adds to a shopping list, #359; the build pick list
// view assembles the designators the user ticks, #360).

{
  const ascending = "asc";

  /** A decimal string or number as a number; null for anything that is not one. */
  const toNumber = (value) => {
    if (value === null || value === undefined || value === "") {
      return null;
    }

    const number = typeof value === "number" ? value : Number(value);

    return Number.isFinite(number) ? number : null;
  };

  /**
   * Compares two cell values. Numbers (and decimal strings, `kind` "number") compare numerically,
   * text case-insensitively and naturally ("R2" before "R10"). Empty values sort last whichever the
   * direction, so a sort never buries the rows that have a value.
   */
  const compareValues = (left, right, kind = "text") => {
    const a = kind === "number" ? toNumber(left) : left ?? null;
    const b = kind === "number" ? toNumber(right) : right ?? null;
    const aEmpty = a === null || a === "";
    const bEmpty = b === null || b === "";

    if (aEmpty || bEmpty) {
      return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
    }

    if (kind === "number") {
      return a - b;
    }

    return String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
  };

  /** A sorted copy of `rows`; empty values stay last in both directions; ties keep their order. */
  const sortRows = (rows, column, direction = ascending) => {
    if (!column) {
      return [...rows];
    }

    const sign = direction === ascending ? 1 : -1;

    return rows
      .map((row, index) => ({ row, index, value: column.value(row) }))
      .sort((left, right) => {
        const leftEmpty = toEmpty(left.value, column.kind);
        const rightEmpty = toEmpty(right.value, column.kind);

        if (leftEmpty !== rightEmpty) {
          return leftEmpty ? 1 : -1;
        }

        return sign * compareValues(left.value, right.value, column.kind) || left.index - right.index;
      })
      .map(({ row }) => row);
  };

  const toEmpty = (value, kind) =>
    kind === "number" ? toNumber(value) === null : value === null || value === undefined || value === "";

  /** The rows where every word of `text` appears in one of `fields(row)`, case-insensitively. */
  const filterRows = (rows, text, fields) => {
    const words = String(text ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    if (words.length === 0) {
      return [...rows];
    }

    return rows.filter((row) => {
      const haystack = fields(row)
        .filter((value) => value !== null && value !== undefined)
        .join("\n")
        .toLowerCase();

      return words.every((word) => haystack.includes(word));
    });
  };

  /** The message of a tool's error result (`{ error: { message } }` in its text), or null. */
  const resultError = (result) => {
    if (!result?.isError) {
      return null;
    }

    const text = result.content?.find((block) => block.type === "text")?.text ?? "";

    try {
      return JSON.parse(text)?.error?.message ?? (text || "The call failed.");
    } catch {
      return text || "The call failed.";
    }
  };

  /** A DOM element: `props` become properties (`on…` become listeners), children are appended. */
  const el = (tag, props = {}, children = []) => {
    const element = document.createElement(tag);

    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) {
        continue;
      }

      if (key.startsWith("on") && typeof value === "function") {
        element.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "dataset") {
        Object.assign(element.dataset, value);
      } else if (key in element && key !== "list") {
        element[key] = value;
      } else {
        element.setAttribute(key, value === true ? "" : String(value));
      }
    }

    element.append(...[children].flat().filter((child) => child !== null && child !== undefined && child !== false));

    return element;
  };

  /**
   * A sortable table. `columns`: `{ key, label, kind: "text" | "number", value(row), render?(row) }`;
   * `sort`: `{ key, direction }` or null; `onSort(key)` when a header is pressed.
   */
  const renderTable = ({ columns, rows, sort, onSort, caption }) => {
    const header = el(
      "tr",
      {},
      columns.map((column) => {
        const active = sort?.key === column.key;
        const label = [column.label, active ? (sort.direction === ascending ? " ▲" : " ▼") : ""].join("");

        return el(
          "th",
          {
            scope: "col",
            className: column.kind === "number" ? "number" : "",
            "aria-sort": active ? (sort.direction === ascending ? "ascending" : "descending") : "none"
          },
          el("button", { type: "button", className: "sort", onclick: () => onSort(column.key) }, label)
        );
      })
    );
    const body = rows.map((row) =>
      el(
        "tr",
        {},
        columns.map((column) => {
          const content = column.render ? column.render(row) : column.value(row);

          return el(
            "td",
            { className: column.kind === "number" ? "number" : "" },
            content === null || content === undefined || content === "" ? el("span", { className: "empty" }, "—") : content
          );
        })
      )
    );

    return el("table", {}, [
      caption ? el("caption", {}, caption) : null,
      el("thead", {}, header),
      el("tbody", {}, body)
    ]);
  };

  /** The host's theme, colour and font variables, applied to the page (Claude's style guide). */
  const applyHostContext = (context) => {
    const sdk = globalThis.OsoMcpApps;

    if (context?.theme) {
      sdk.applyDocumentTheme(context.theme);
    }

    if (context?.styles?.variables) {
      sdk.applyHostStyleVariables(context.styles.variables);
    }

    if (context?.styles?.css?.fonts) {
      sdk.applyHostFonts(context.styles.css.fonts);
    }
  };

  /**
   * Connects the view to its host. The handlers are set before the handshake, so the tool's first
   * input and result are not missed. Returns the connection: the call's arguments as the host
   * reported them, `callTool` (which keeps the call's `workspace` argument, so a view never reaches
   * another workspace than the call it shows) and `openLink` (a record's `url`, opened by the host).
   */
  const connect = async ({ name, onToolInput, onToolResult, onToolCancelled }) => {
    const sdk = globalThis.OsoMcpApps;
    const app = new sdk.App({ name, version: "1.0.0" });
    let toolArguments = {};

    app.ontoolinput = (params) => {
      toolArguments = params?.arguments ?? {};
      onToolInput?.(toolArguments);
    };
    app.ontoolresult = (result) => onToolResult(result);
    app.ontoolcancelled = () => onToolCancelled?.();
    app.onhostcontextchanged = (changed) => applyHostContext(changed);

    await app.connect();
    applyHostContext(app.getHostContext());

    return {
      app,
      toolArguments: () => toolArguments,
      callTool: (toolName, args = {}) => {
        const workspace = toolArguments.workspace;

        return app.callServerTool({
          name: toolName,
          arguments: workspace === undefined ? args : { workspace, ...args }
        });
      },
      openLink: (url) => app.openLink({ url })
    };
  };

  globalThis.OsoMcpView = Object.freeze({
    compareValues,
    sortRows,
    filterRows,
    resultError,
    toNumber,
    el,
    renderTable,
    connect
  });
}
