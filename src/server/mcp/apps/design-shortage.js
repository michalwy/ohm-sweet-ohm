// The design shortage view (#359, ADR 0033): what an `analyze_shortage` call found missing to build
// a design revision, as the app's shortage panel shows it, and a way to put what is missing on a
// shopping list, line by line.
//
// - "BOM lines": per line, required, available (on hand only), incoming (on order or from another
//   build), short now and short after delivery — the tool's own numbers (the owner,
//   2026-12-16: available is on-hand stock only, incoming is shown apart).
// - "To buy": the tool's procurement items, each at the quantity the tool says to buy. Per item the
//   user can change the quantity, choose one of the item's substitutes (the tool's `candidates`),
//   see the stock of each, and add it to a shopping list. One part has several items when its
//   substitutes fit only some of the quantity (#750), so everything here is kept per item.
//
// The view changes data only by adding to a shopping list, and only through `add_shopping_list_items`
// — the tool the app's own "Create shopping list" dialog uses — with the part and quantity the user
// chose. Everything else it reads: `list_shopping_lists` for the lists to add to, `get_part` for a
// substitute's stock. Every call goes through the host as the connection's caller, in the call's own
// workspace, so the tools' permissions and rules apply unchanged; the view adds none.
//
// The pure part (`OsoDesignShortage`) runs without a page, so the unit tests can load it; the page
// part starts only where there is a document.

const { connect, el, renderTable, resultError, sortRows } = globalThis.OsoMcpView;

/** A quantity as the app's shortage panel shows it: whole numbers as they are, else 2 decimals. */
const formatQty = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }

  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
};

/** A line the shortage panel flags: short now, short after delivery, or with no matching part. */
const isShortLine = (line) => line.gapQty > 0 || line.gapAfterIncomingQty > 0 || line.matchCount === 0;

/** The shortage panel's rule: nothing short after delivery, unmatched, to buy or cyclic. */
const isFulfillable = (analysis) =>
  !analysis.lines.some((line) => line.gapAfterIncomingQty > 0 || line.matchCount === 0) &&
  analysis.procurement.length === 0 &&
  analysis.cycles.length === 0;

/** The one-line verdict the shortage panel shows, with its tone. */
const verdict = (analysis) => {
  if (isFulfillable(analysis)) {
    return analysis.requiresIncoming
      ? {
          tone: "warning",
          text: "All components can be fulfilled once incoming stock (on order or from another build) arrives, but not from stock on hand yet."
        }
      : { tone: "success", text: "All components can be fulfilled from available stock." };
  }

  return { tone: "danger", text: "This build cannot be fully made from available stock." };
};

/**
 * The arguments of the `add_shopping_list_items` call that adds one item: the chosen part, at the
 * quantity typed (spaces trimmed), to the chosen list. The tool checks the quantity; the view only
 * refuses to send nothing.
 */
const addItemsArguments = ({ listId, partId, quantity }) => {
  const typed = String(quantity ?? "").trim();

  if (!listId) {
    return { ok: false, error: "Choose a shopping list first." };
  }

  if (!partId) {
    return { ok: false, error: "Choose a part to buy." };
  }

  if (typed === "") {
    return { ok: false, error: "Enter a quantity." };
  }

  return { ok: true, arguments: { listId, items: [{ partId, quantity: typed }] } };
};

/** What identifies a procurement item; an answer from before #750 has no id, and one item per part. */
const itemKey = (item) => item.id ?? item.partId;

/**
 * The procurement items, each with the part chosen so far and the quantity typed so far (`choices`
 * by `itemKey`); an item not touched yet buys its own part at the tool's quantity.
 */
const procurementRows = (procurement, choices = new Map()) =>
  procurement.map((item) => {
    const choice = choices.get(itemKey(item));
    const chosenPartId = choice?.partId ?? item.partId;
    const chosen = item.candidates.find((candidate) => candidate.partId === chosenPartId) ?? {
      partId: item.partId,
      catalogNumber: item.catalogNumber,
      manufacturerName: item.manufacturerName
    };

    return {
      item,
      chosen,
      isSubstitute: chosen.partId !== item.partId,
      quantity: choice?.quantity ?? formatQty(item.shortageQty)
    };
  });

globalThis.OsoDesignShortage = Object.freeze({
  formatQty,
  isShortLine,
  isFulfillable,
  verdict,
  addItemsArguments,
  itemKey,
  procurementRows
});

const LINE_FILTERS = [
  { value: "short", label: "Short lines", test: isShortLine },
  { value: "all", label: "All lines", test: () => true }
];

const start = async () => {
  const root = document.getElementById("root");

  const state = {
    phase: "waiting", // waiting → ready | error | cancelled
    error: null,
    analysis: null,
    lineFilter: "short",
    lineSort: null,
    /** By `itemKey`: `{ partId, quantity }` chosen in the view. */
    choices: new Map(),
    /** By `itemKey`: whether its parts' stock is shown. */
    expanded: new Set(),
    /** By part id: `{ status: "loading" | "ready" | "error", part?, error? }` from `get_part`. */
    stock: new Map(),
    lists: { status: "idle", items: [], error: null },
    listId: "",
    /** By `itemKey`: `{ status: "adding" | "error", error? }`. */
    adding: new Map(),
    /** What was added, newest last: `{ catalogNumber, manufacturerName, quantity, listName, listUrl }`. */
    added: []
  };

  let host = null;

  const open = (event, url) => {
    event.preventDefault();
    host?.openLink(url);
  };

  const link = (url, text, title) =>
    url ? el("a", { href: url, title, onclick: (event) => open(event, url) }, text) : text;

  // --- Lines ---

  const formatHolder = (holder) =>
    `${holder.designName} rev ${holder.revisionNumber} (${formatQty(holder.heldQty)} ${holder.state === "ALLOCATING" ? "allocated" : "reserved"})`;

  const lineColumns = [
    {
      key: "designators",
      label: "Designators",
      kind: "text",
      value: (line) => line.designators,
      render: (line) =>
        el("span", {}, [
          line.designators,
          line.matchCount === 0 ? el("span", { className: "badge warning" }, "No matching part") : null,
          line.matchCount > 0 && line.sourcingDesignName
            ? el("span", { className: "badge" }, `via ${line.sourcingDesignName}`)
            : null,
          // Other builds holding the line's parts (#420); absent from an older server's answer.
          line.heldByOtherBuilds?.length
            ? el("div", { className: "empty" }, `Held by other builds: ${line.heldByOtherBuilds.map(formatHolder).join(", ")}`)
            : null
        ])
    },
    {
      key: "line",
      label: "Category",
      kind: "text",
      value: (line) => line.categoryName ?? (line.pinnedPartId ? "Pinned part" : null)
    },
    { key: "required", label: "Required", kind: "number", value: (line) => line.requiredQty, render: (line) => formatQty(line.requiredQty) },
    { key: "available", label: "Available", kind: "number", value: (line) => line.availableQty, render: (line) => formatQty(line.availableQty) },
    { key: "incoming", label: "Incoming", kind: "number", value: (line) => line.incomingQty, render: (line) => formatQty(line.incomingQty) },
    {
      key: "gap",
      label: "Short now",
      kind: "number",
      value: (line) => line.gapQty,
      render: (line) =>
        el(
          "span",
          { className: line.gapQty > 0 ? (line.gapAfterIncomingQty > 0 ? "tone-danger" : "tone-warning") : "" },
          formatQty(line.gapQty)
        )
    },
    {
      key: "gapAfterIncoming",
      label: "Short after delivery",
      kind: "number",
      value: (line) => line.gapAfterIncomingQty,
      render: (line) =>
        el("span", { className: line.gapAfterIncomingQty > 0 ? "tone-danger" : "" }, formatQty(line.gapAfterIncomingQty))
    }
  ];

  const linesSection = () => {
    const lines = state.analysis.lines;
    const filter = LINE_FILTERS.find((candidate) => candidate.value === state.lineFilter) ?? LINE_FILTERS[0];
    const column = lineColumns.find((candidate) => candidate.key === state.lineSort?.key);
    const filtered = lines.filter(filter.test);
    const shown = column ? sortRows(filtered, column, state.lineSort.direction) : filtered;

    return el("section", {}, [
      el("div", { className: "toolbar" }, [
        el("h2", {}, "BOM lines"),
        el(
          "select",
          {
            "aria-label": "Lines",
            onchange: (event) => {
              state.lineFilter = event.target.value;
              render();
            }
          },
          LINE_FILTERS.map((option) =>
            el("option", { value: option.value, selected: option.value === state.lineFilter }, option.label)
          )
        ),
        el("span", { className: "status" }, `${shown.length} of ${lines.length} line${lines.length === 1 ? "" : "s"}`)
      ]),
      shown.length > 0
        ? el(
            "div",
            { className: "table-wrap" },
            renderTable({
              columns: lineColumns,
              rows: shown,
              sort: state.lineSort,
              onSort: (key) => {
                const direction = state.lineSort?.key === key && state.lineSort.direction === "asc" ? "desc" : "asc";

                state.lineSort = { key, direction };
                render();
              }
            })
          )
        : el("div", { className: "message" }, lines.length === 0 ? "The revision's BOM has no lines." : "No line is short.")
    ]);
  };

  // --- Shopping lists ---

  const loadLists = async () => {
    state.lists = { status: "loading", items: [], error: null };
    render();

    try {
      const items = [];
      let cursor = null;

      // The open ones, as in the app's list picker, newest first; at most 10 pages of 100.
      for (let page = 0; page < 10; page += 1) {
        const result = await host.callTool("list_shopping_lists", { status: "open", pageSize: 100, ...(cursor ? { cursor } : {}) });
        const error = resultError(result);

        if (error) {
          throw new Error(error);
        }

        items.push(...(result.structuredContent?.items ?? []));
        cursor = result.structuredContent?.nextCursor ?? null;

        if (!cursor) {
          break;
        }
      }

      state.lists = { status: "ready", items, error: null };

      if (!items.some((list) => list.id === state.listId)) {
        state.listId = items[0]?.id ?? "";
      }
    } catch (error) {
      state.lists = {
        status: "error",
        items: [],
        error: error instanceof Error ? error.message : "The shopping lists could not be loaded."
      };
    }

    render();
  };

  const listPicker = () => {
    const { status, items, error } = state.lists;
    const reload = el("button", { type: "button", className: "action", onclick: loadLists }, "Reload lists");

    if (status === "idle" || status === "loading") {
      return el("span", { className: "status" }, "Loading shopping lists…");
    }

    if (status === "error") {
      return el("span", {}, [el("span", { className: "tone-danger", role: "alert" }, error), " ", reload]);
    }

    if (items.length === 0) {
      return el("span", {}, [
        el("span", { className: "status" }, "This workspace has no open shopping list. Create one in OhmSweetOhm or ask for one, then"),
        " ",
        reload
      ]);
    }

    return el("span", { className: "picker" }, [
      el("label", { htmlFor: "shopping-list" }, "Add to"),
      el(
        "select",
        {
          id: "shopping-list",
          onchange: (event) => {
            state.listId = event.target.value;
          }
        },
        items.map((list) =>
          el("option", { value: list.id, selected: list.id === state.listId }, `${list.name} (${list.itemCount} item${list.itemCount === 1 ? "" : "s"})`)
        )
      ),
      reload
    ]);
  };

  // --- To buy ---

  const loadStock = async (partIds) => {
    const missing = partIds.filter((partId) => !state.stock.has(partId) || state.stock.get(partId).status === "error");

    for (const partId of missing) {
      state.stock.set(partId, { status: "loading" });
    }

    render();

    await Promise.all(
      missing.map(async (partId) => {
        try {
          const result = await host.callTool("get_part", { id: partId });
          const error = resultError(result);

          state.stock.set(partId, error ? { status: "error", error } : { status: "ready", part: result.structuredContent });
        } catch (error) {
          state.stock.set(partId, {
            status: "error",
            error: error instanceof Error ? error.message : "The part could not be loaded."
          });
        }
      })
    );

    render();
  };

  const toggleStock = (row) => {
    const key = itemKey(row.item);

    if (state.expanded.has(key)) {
      state.expanded.delete(key);
      render();
      return;
    }

    state.expanded.add(key);
    void loadStock(row.item.candidates.map((candidate) => candidate.partId));
  };

  /** The item's row as the user left it: the quantity field updates the state without a render. */
  const current = (item) => procurementRows([item], state.choices)[0];

  const choose = (row, partId) => {
    state.choices.set(itemKey(row.item), { partId, quantity: current(row.item).quantity });
    render();
  };

  const add = async (shown) => {
    const row = current(shown.item);
    const key = itemKey(row.item);
    const request = addItemsArguments({ listId: state.listId, partId: row.chosen.partId, quantity: row.quantity });

    if (!request.ok) {
      state.adding.set(key, { status: "error", error: request.error });
      render();
      return;
    }

    state.adding.set(key, { status: "adding" });
    render();

    try {
      const result = await host.callTool("add_shopping_list_items", request.arguments);
      const error = resultError(result);

      if (error) {
        state.adding.set(key, { status: "error", error });
      } else {
        const list = result.structuredContent?.list;

        state.adding.delete(key);
        state.added.push({
          itemKey: key,
          catalogNumber: row.chosen.catalogNumber,
          manufacturerName: row.chosen.manufacturerName,
          quantity: request.arguments.items[0].quantity,
          listName: list?.name ?? "the shopping list",
          listUrl: list?.url ?? null
        });

        // The list's item count changed; keep the picker's numbers true.
        state.lists = {
          ...state.lists,
          items: state.lists.items.map((candidate) =>
            candidate.id === list?.id ? { ...candidate, itemCount: list.items.length } : candidate
          )
        };
      }
    } catch (error) {
      state.adding.set(key, {
        status: "error",
        error: error instanceof Error ? error.message : "The part could not be added."
      });
    }

    render();
  };

  const stockCell = (partId, field) => {
    const entry = state.stock.get(partId);

    if (!entry || entry.status === "loading") {
      return el("span", { className: "empty" }, "…");
    }

    if (entry.status === "error") {
      return el("span", { className: "empty", title: entry.error }, "—");
    }

    return entry.part?.[field] ?? el("span", { className: "empty" }, "—");
  };

  const stockRow = (row) =>
    el("tr", { className: "detail" }, [
      el(
        "td",
        { colSpan: 6 },
        el("table", { className: "inner" }, [
          el(
            "thead",
            {},
            el("tr", {}, [
              el("th", { scope: "col" }, "Part"),
              el("th", { scope: "col" }, "Manufacturer"),
              el("th", { scope: "col", className: "number" }, "In stock"),
              el("th", { scope: "col", className: "number" }, "Available"),
              el("th", { scope: "col", className: "number" }, "On order"),
              el("th", { scope: "col" }, "")
            ])
          ),
          el(
            "tbody",
            {},
            row.item.candidates.map((candidate) => {
              const part = state.stock.get(candidate.partId)?.part;
              const chosen = candidate.partId === row.chosen.partId;

              return el("tr", {}, [
                el("td", {}, [
                  link(part?.url, candidate.catalogNumber, "Open in OhmSweetOhm"),
                  candidate.partId === row.item.partId ? el("span", { className: "badge" }, "suggested") : null
                ]),
                el("td", {}, candidate.manufacturerName),
                el("td", { className: "number" }, stockCell(candidate.partId, "currentStock")),
                el("td", { className: "number" }, stockCell(candidate.partId, "availableQuantity")),
                el("td", { className: "number" }, stockCell(candidate.partId, "onOrderQuantity")),
                el(
                  "td",
                  {},
                  chosen
                    ? el("span", { className: "status" }, "Chosen")
                    : el("button", { type: "button", className: "action small", onclick: () => choose(row, candidate.partId) }, "Buy this")
                )
              ]);
            })
          )
        ])
      )
    ]);

  const buyRow = (row) => {
    const key = itemKey(row.item);
    const adding = state.adding.get(key);
    const addedHere = state.added.filter((entry) => entry.itemKey === key);
    const substitutes = row.item.candidates.length - 1;

    return el("tr", {}, [
      el("td", {}, [
        row.item.candidates.length > 1
          ? el(
              "select",
              { "aria-label": `Part to buy for ${row.item.catalogNumber}`, onchange: (event) => choose(row, event.target.value) },
              row.item.candidates.map((candidate) =>
                el(
                  "option",
                  { value: candidate.partId, selected: candidate.partId === row.chosen.partId },
                  `${candidate.catalogNumber} — ${candidate.manufacturerName}`
                )
              )
            )
          : row.chosen.catalogNumber,
        row.isSubstitute ? el("span", { className: "badge" }, `instead of ${row.item.catalogNumber}`) : null
      ]),
      el("td", {}, row.chosen.manufacturerName),
      el("td", { className: "number" }, formatQty(row.item.shortageQty)),
      el(
        "td",
        {},
        el(
          "button",
          { type: "button", className: "link", "aria-expanded": state.expanded.has(key), onclick: () => toggleStock(row) },
          substitutes > 0 ? `Stock · ${substitutes} substitute${substitutes === 1 ? "" : "s"}` : "Stock"
        )
      ),
      el(
        "td",
        { className: "number" },
        el("input", {
          type: "text",
          inputMode: "decimal",
          className: "quantity",
          "aria-label": `Quantity of ${row.chosen.catalogNumber}`,
          value: row.quantity,
          // Kept without re-rendering, so the field keeps its focus while typing.
          oninput: (event) => state.choices.set(key, { partId: row.chosen.partId, quantity: event.target.value })
        })
      ),
      el("td", {}, [
        el(
          "button",
          {
            type: "button",
            className: "action",
            disabled: adding?.status === "adding" || state.lists.status !== "ready" || !state.listId,
            onclick: () => add(row)
          },
          adding?.status === "adding" ? "Adding…" : addedHere.length > 0 ? "Add again" : "Add"
        ),
        addedHere.length > 0
          ? el("div", { className: "status" }, `Added ${addedHere.map((entry) => entry.quantity).join(" + ")}`)
          : null,
        adding?.status === "error" ? el("div", { className: "tone-danger", role: "alert" }, adding.error) : null
      ])
    ]);
  };

  const buySection = () => {
    const rows = procurementRows(state.analysis.procurement, state.choices);

    if (rows.length === 0) {
      return null;
    }

    return el("section", {}, [
      el("div", { className: "toolbar" }, [el("h2", {}, "To buy"), listPicker()]),
      el(
        "p",
        { className: "status" },
        "What to buy after delivery, so stock already on order is not bought again. Change the quantity or choose a substitute before adding."
      ),
      el(
        "div",
        { className: "table-wrap" },
        el("table", {}, [
          el(
            "thead",
            {},
            el("tr", {}, [
              el("th", { scope: "col" }, "Part"),
              el("th", { scope: "col" }, "Manufacturer"),
              el("th", { scope: "col", className: "number" }, "Missing"),
              el("th", { scope: "col" }, "Substitutes"),
              el("th", { scope: "col", className: "number" }, "Quantity"),
              el("th", { scope: "col" }, "")
            ])
          ),
          el(
            "tbody",
            {},
            rows.flatMap((row) => (state.expanded.has(itemKey(row.item)) ? [buyRow(row), stockRow(row)] : [buyRow(row)]))
          )
        ])
      )
    ]);
  };

  const addedSection = () =>
    state.added.length === 0
      ? null
      : el("section", { "aria-live": "polite" }, [
          el("h2", {}, "Added to shopping lists"),
          el(
            "ul",
            {},
            state.added.map((entry) =>
              el("li", {}, [
                `${entry.quantity} × ${entry.catalogNumber} (${entry.manufacturerName}) → `,
                link(entry.listUrl, entry.listName, "Open in OhmSweetOhm")
              ])
            )
          )
        ]);

  const cyclesSection = () =>
    state.analysis.cycles.length === 0
      ? null
      : el("section", {}, [
          el("h2", {}, "Design cycles detected"),
          el(
            "ul",
            {},
            state.analysis.cycles.map((cycle) => el("li", { className: "tone-danger" }, cycle.path.join(" → ")))
          )
        ]);

  const heading = () => {
    const target = host?.toolArguments().targetQuantity;
    const { tone, text } = verdict(state.analysis);

    return el("div", { className: "summary" }, [
      typeof target === "number" ? el("strong", {}, `Building ${formatQty(target)}`) : null,
      el("span", { className: `tone-${tone}` }, text)
    ]);
  };

  const render = () => {
    if (state.phase === "waiting") {
      root.replaceChildren(el("div", { className: "message" }, "Analyzing the shortage…"));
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

    root.replaceChildren(
      ...[heading(), cyclesSection(), linesSection(), buySection(), addedSection()].filter(Boolean)
    );
  };

  const takeResult = (result) => {
    const error = resultError(result);
    const analysis = result?.structuredContent;

    if (error || !analysis || !Array.isArray(analysis.lines) || !Array.isArray(analysis.procurement)) {
      state.phase = "error";
      state.error = error ?? "The result has no shortage to show.";
      return;
    }

    state.phase = "ready";
    state.error = null;
    state.analysis = { ...analysis, cycles: analysis.cycles ?? [] };
    state.choices = new Map();
    state.expanded = new Set();
    state.adding = new Map();
  };

  render();

  try {
    host = await connect({
      name: "OhmSweetOhm design shortage",
      onToolResult: (result) => {
        takeResult(result);
        render();

        if (host && state.phase === "ready" && state.analysis.procurement.length > 0 && state.lists.status === "idle") {
          void loadLists();
        }
      },
      onToolCancelled: () => {
        state.phase = "cancelled";
        render();
      }
    });

    // A result that arrived during the handshake found no host to load the lists with.
    if (state.phase === "ready" && state.analysis.procurement.length > 0 && state.lists.status === "idle") {
      void loadLists();
    }
  } catch {
    state.phase = "error";
    state.error = "The view could not connect to the conversation.";
    render();
  }
};

if (globalThis.document) {
  void start();
}
