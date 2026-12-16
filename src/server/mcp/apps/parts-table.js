// The parts and stock view (#355, ADR 0033): the parts a `list_parts` call returned, with their
// stock, in a read-only table. Filter and sort the loaded parts, load the call's next page, and open
// a part in OhmSweetOhm. It shows the call's result and calls only `list_parts` again, with the
// call's own arguments and the next page's cursor, so it shows nothing the tool does not.
//
// Quantities are the tool's own: "In stock" across all locations, "Available" is in stock minus
// reserved, "On order" is on open purchase orders — incoming stock is never counted as available.

const { connect, el, filterRows, renderTable, resultError, sortRows, toNumber } = globalThis.OsoMcpView;

const root = document.getElementById("root");

const STOCK_FILTERS = [
  { value: "all", label: "All parts", test: () => true },
  { value: "in-stock", label: "In stock", test: (part) => (toNumber(part.currentStock) ?? 0) > 0 },
  { value: "out-of-stock", label: "Out of stock", test: (part) => (toNumber(part.currentStock) ?? 0) <= 0 }
];

const state = {
  phase: "waiting", // waiting → ready | error | cancelled
  error: null,
  parts: [],
  nextCursor: null,
  filteredCount: 0,
  totalCount: 0,
  loadingMore: false,
  text: "",
  stock: "all",
  sort: null
};

let host = null;

const openPart = (event, part) => {
  event.preventDefault();
  host?.openLink(part.url);
};

const columns = [
  { key: "manufacturer", label: "Manufacturer", kind: "text", value: (part) => part.manufacturerName },
  {
    key: "catalogNumber",
    label: "Catalog number",
    kind: "text",
    value: (part) => part.catalogNumber,
    render: (part) =>
      part.url
        ? el("a", { href: part.url, title: "Open in OhmSweetOhm", onclick: (event) => openPart(event, part) }, part.catalogNumber)
        : part.catalogNumber
  },
  { key: "description", label: "Description", kind: "text", value: (part) => part.description },
  { key: "value", label: "Value", kind: "text", value: (part) => part.valueDisplayValue },
  { key: "category", label: "Category", kind: "text", value: (part) => part.primaryCategoryPath },
  { key: "location", label: "Default location", kind: "text", value: (part) => part.defaultLocationName },
  { key: "inStock", label: "In stock", kind: "number", value: (part) => part.currentStock },
  { key: "available", label: "Available", kind: "number", value: (part) => part.availableQuantity },
  { key: "onOrder", label: "On order", kind: "number", value: (part) => part.onOrderQuantity }
];

const searchedFields = (part) => [
  part.manufacturerName,
  part.catalogNumber,
  part.description,
  part.valueDisplayValue,
  part.primaryCategoryPath,
  part.secondaryCategoryPath,
  part.defaultLocationName
];

const visibleParts = () => {
  const stockFilter = STOCK_FILTERS.find((filter) => filter.value === state.stock) ?? STOCK_FILTERS[0];
  const filtered = filterRows(state.parts, state.text, searchedFields).filter(stockFilter.test);
  const column = columns.find((candidate) => candidate.key === state.sort?.key);

  return column ? sortRows(filtered, column, state.sort.direction) : filtered;
};

/** Takes a `list_parts` page: the first replaces what is shown, a later one is appended. */
const takePage = (result, { append }) => {
  const error = resultError(result);
  const page = result?.structuredContent;

  if (error || !page || !Array.isArray(page.items)) {
    if (append) {
      state.error = error ?? "The next page could not be read.";
    } else {
      state.phase = "error";
      state.error = error ?? "The result has no parts to show.";
    }

    return;
  }

  state.phase = "ready";
  state.error = null;
  state.parts = append ? [...state.parts, ...page.items] : page.items;
  state.nextCursor = page.nextCursor ?? null;
  state.filteredCount = page.filteredCount ?? state.parts.length;
  state.totalCount = page.totalCount ?? state.parts.length;
};

const loadMore = async () => {
  if (!host || !state.nextCursor || state.loadingMore) {
    return;
  }

  state.loadingMore = true;
  render();

  try {
    // The call's own arguments (search, filters, sort, page size, workspace) and the next cursor.
    takePage(await host.callTool("list_parts", { ...host.toolArguments(), cursor: state.nextCursor }), {
      append: true
    });
  } catch (error) {
    state.error = error instanceof Error ? error.message : "The next page could not be loaded.";
  } finally {
    state.loadingMore = false;
    render();
  }
};

const toggleSort = (key) => {
  const direction = state.sort?.key === key && state.sort.direction === "asc" ? "desc" : "asc";

  state.sort = { key, direction };
  render();
};

const toolbar = () =>
  el("div", { className: "toolbar" }, [
    el("input", {
      type: "search",
      placeholder: "Filter loaded parts…",
      "aria-label": "Filter loaded parts",
      value: state.text,
      oninput: (event) => {
        state.text = event.target.value;
        renderResults();
      }
    }),
    el(
      "select",
      {
        "aria-label": "Stock",
        onchange: (event) => {
          state.stock = event.target.value;
          renderResults();
        }
      },
      STOCK_FILTERS.map((filter) =>
        el("option", { value: filter.value, selected: filter.value === state.stock }, filter.label)
      )
    )
  ]);

const results = () => {
  const parts = visibleParts();
  const loaded = state.parts.length;
  const summary =
    `${parts.length === loaded ? `${loaded}` : `${parts.length} of ${loaded}`} loaded part${loaded === 1 ? "" : "s"} shown` +
    ` · ${state.filteredCount} match the request · ${state.totalCount} in the workspace`;

  return el("div", {}, [
    parts.length > 0
      ? el(
          "div",
          { className: "table-wrap" },
          renderTable({ columns, rows: parts, sort: state.sort, onSort: toggleSort })
        )
      : el("div", { className: "message" }, loaded === 0 ? "No parts match the request." : "No loaded part matches the filter."),
    el("div", { className: "footer" }, [
      el("span", { className: "status", role: "status" }, summary),
      state.nextCursor
        ? el(
            "button",
            { type: "button", className: "action", disabled: state.loadingMore, onclick: loadMore },
            state.loadingMore ? "Loading…" : "Load more"
          )
        : null
    ]),
    state.error ? el("div", { className: "message error", role: "alert" }, state.error) : null
  ]);
};

let resultsHolder = null;

/** Re-renders the table and its footer only, so the filter field keeps its focus while typing. */
const renderResults = () => {
  if (resultsHolder) {
    resultsHolder.replaceChildren(results());
  }
};

const render = () => {
  if (state.phase === "waiting") {
    root.replaceChildren(el("div", { className: "message" }, "Loading parts…"));
    return;
  }

  if (state.phase === "cancelled") {
    root.replaceChildren(el("div", { className: "message" }, "The call was cancelled."));
    return;
  }

  if (state.phase === "error") {
    root.replaceChildren(el("div", { className: "message error", role: "alert" }, state.error));
    return;
  }

  if (!resultsHolder || !root.contains(resultsHolder)) {
    resultsHolder = el("div");
    root.replaceChildren(toolbar(), resultsHolder);
  }

  renderResults();
};

render();

try {
  host = await connect({
    name: "OhmSweetOhm parts and stock",
    onToolResult: (result) => {
      takePage(result, { append: false });
      render();
    },
    onToolCancelled: () => {
      state.phase = "cancelled";
      render();
    }
  });
} catch {
  state.phase = "error";
  state.error = "The view could not connect to the conversation.";
  render();
}
