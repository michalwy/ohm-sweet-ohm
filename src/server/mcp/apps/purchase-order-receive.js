// The purchase order receiving view (#356, ADR 0033): what a `get_purchase_order` call returned,
// with every open line of an ordered order, its ordered, received and still-open quantity, and the
// quantity and storage location it would be received with — each editable — and one button that
// receives the lines the user chose.
//
// - A line is received only when the user ticks it (editing its quantity or location ticks it);
//   the lines left untouched are not received.
// - Pressing **Receive** receives each chosen line through `receive_purchase_order_items` — the tool
//   behind the app's own **Receive** — with exactly the quantity and location shown, and shows each
//   line's result: received, or failed and why. Quantity, location, over-delivery and every other
//   rule are the tool's: the view adds none, and nothing is received before the button is pressed.
// - One received date for the lines chosen (#788); left empty it is now. A past one is judged by the tool,
//   and shows for each part line how many are in stock now and how many of its pieces are gone (#789).
// - A part line goes into its part's default location, else the workspace's default location, when
//   either can take stock; a free-text line books no stock and has no location.
// - An equipment line (#895) becomes equipment records: one for each piece or one with the quantity,
//   at the location shown, or more of the record the line names. Serial numbers and warranties are
//   entered in the app or told to the assistant.
//
// The order's lines carry no location list, so the view reads `list_locations` (the locations that
// can take stock) and `get_workspace` (its default location). Every call goes through the host as
// the connection's caller, in the call's own workspace, so the tools' permissions and rules apply
// unchanged.
//
// The pure part (`OsoPurchaseOrderReceive`) runs without a page, so the unit and integration tests
// can load it; the page part starts only where there is a document.

const { compareValues, connect, el, resultError } = globalThis.OsoMcpView;

/** Only an ordered purchase order can be received (`order-not-ordered`, or final, otherwise). */
const canReceive = (status) => status === "ORDERED";

/** A plain decimal string greater than zero: what a receipt's quantity must be. */
const isQuantity = (text) => /^\d+(\.\d+)?$/.test(String(text ?? "").trim()) && /[1-9]/.test(String(text));

/** `a - b` for plain decimal strings, exactly, as a plain decimal string ("0" at least). */
const subtract = (a, b) => {
  const parse = (text) => {
    const [whole, fraction = ""] = String(text ?? "0").trim().split(".");

    return { whole: whole || "0", fraction };
  };
  const left = parse(a);
  const right = parse(b);
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const scaled = (part) => BigInt(`${part.whole}${part.fraction.padEnd(scale, "0")}`);
  let difference = scaled(left) - scaled(right);

  if (difference <= 0n) {
    return "0";
  }

  let text = difference.toString().padStart(scale + 1, "0");

  if (scale > 0) {
    text = `${text.slice(0, -scale)}.${text.slice(-scale)}`.replace(/\.?0+$/, "");
  }

  return text;
};

/** Whether `a` is greater than `b`, for plain decimal strings. */
const greaterThan = (a, b) => subtract(a, b) !== "0";

/** The locations a receipt can put stock into, by path. */
const locationChoices = (locations) =>
  (locations ?? [])
    .filter((location) => location.isAssignable && !location.isArchived)
    .sort((a, b) => compareValues(a.path, b.path));

/**
 * The order's open lines (something still to receive), in the order's own order, each as a row the
 * user edits: `{ itemId, partId, catalogNumber, manufacturerName, description, ordered, received,
 * open, quantity, gone, inStock, locationId, records, addsTo, selected }`. The quantity starts at what is open; a part line's
 * location at its part's default location, else `defaultLocationId`, when either is in `choices`.
 */
const openRows = (order, { choices = [], defaultLocationId = null } = {}) => {
  const allowed = new Set(choices.map((location) => location.id));
  const goesSomewhere = (item) => item.partId !== null || (item.isEquipment && !item.equipmentId);

  return (order?.items ?? [])
    .map((item) => ({ item, open: item.outstandingQuantity }))
    .filter(({ open }) => open !== "0")
    .map(({ item, open }) => {
      const preferred =
        !goesSomewhere(item)
          ? null
          : ([item.partDefaultLocationId, defaultLocationId].find((id) => id && allowed.has(id)) ?? null);

      return {
        itemId: item.id,
        partId: item.partId,
        catalogNumber: item.partCatalogNumber,
        manufacturerName: item.manufacturerName,
        description: item.partId === null ? item.description : item.partDescription,
        ordered: item.quantity,
        received: item.receivedQuantity,
        open,
        quantity: open,
        gone: "",
        inStock: item.partCurrentStock ?? null,
        locationId: preferred,
        // Null for what becomes no new record.
        records: item.isEquipment && !item.equipmentId ? "EACH" : null,
        addsTo: item.equipmentName ?? null,
        selected: false
      };
    });
};

/** Whether the date field's text is a past time, so that pieces can be gone by now. */
const isPast = (receivedAt) => Boolean(receivedAt) && new Date(receivedAt).getTime() < Date.now() - 60_000;

/** True when a row receives more than is still open: an over-delivery, which the tool allows. */
const isOverDelivery = (row) => isQuantity(row.quantity) && greaterThan(row.quantity, row.open);

/**
 * The `receive_purchase_order_items` call that receives one row, exactly as shown, or why it cannot
 * be sent. `receivedAt` is the date field's text, in the user's own time: empty for now. `requestId`
 * makes a repeated press receive once.
 */
const receiveArguments = ({ orderId, row, timeZone, receivedAt, requestId }) => {
  if (!orderId || !row?.itemId) {
    return { ok: false, error: "The line cannot be identified." };
  }

  const quantity = String(row.quantity ?? "").trim();

  if (!isQuantity(quantity)) {
    return { ok: false, error: "Enter a quantity greater than zero." };
  }

  // Counts only beside the date that shows its field.
  const gone = row.partId !== null && isPast(receivedAt) ? String(row.gone ?? "").trim() : "";

  if (gone && (!/^\d+(\.\d+)?$/.test(gone) || greaterThan(gone, quantity))) {
    return { ok: false, error: "No longer in stock must be between 0 and the quantity." };
  }

  // When all of them are gone, there is nothing to put anywhere.
  if (row.partId !== null && !row.locationId && !(gone && subtract(quantity, gone) === "0")) {
    return { ok: false, error: "Choose a location." };
  }

  const arrived = receivedAt ? new Date(receivedAt) : null;

  if (arrived && Number.isNaN(arrived.getTime())) {
    return { ok: false, error: "Enter the received date, or leave it empty for now." };
  }

  return {
    ok: true,
    arguments: {
      orderId,
      items: [
        {
          itemId: row.itemId,
          quantity,
          ...(gone ? { goneQuantity: gone } : {}),
          // Whether new records need one is the tool's to say: replacements can go back into their own.
          locationId: row.partId === null && !row.records ? null : row.locationId,
          // A record for each piece is what the tool does by itself.
          ...(row.records === "ONE" ? { equipment: { records: "ONE" } } : {})
        }
      ],
      ...(arrived ? { receivedAt: arrived.toISOString() } : {}),
      ...(timeZone ? { timeZone } : {}),
      ...(requestId ? { requestId } : {})
    }
  };
};

/** Whether a result has the shape of an order the view shows. */
const isPurchaseOrder = (value) => Boolean(value && typeof value.id === "string" && Array.isArray(value.items));

globalThis.OsoPurchaseOrderReceive = Object.freeze({
  canReceive,
  isQuantity,
  subtract,
  locationChoices,
  openRows,
  isPast,
  isOverDelivery,
  receiveArguments,
  isPurchaseOrder
});

const STATUS_LABELS = {
  DRAFT: "Draft",
  ORDERED: "Ordered",
  RECEIVED: "Received",
  CLOSED: "Closed",
  CANCELLED: "Cancelled"
};

const start = async () => {
  const root = document.getElementById("root");

  const state = {
    phase: "waiting", // waiting → ready | error | cancelled
    error: null,
    order: null,
    /** `list_locations` and `get_workspace`, read once the order is shown. */
    places: { status: "idle", choices: [], defaultLocationId: null, error: null },
    rows: [],
    /** The date field's text; empty for now. */
    receivedAt: "",
    /** By item id: `{ status: "receiving" | "received" | "error", message? }`. */
    results: new Map(),
    receiving: false
  };

  let host = null;

  const timeZone = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  };

  const newRequestId = () =>
    globalThis.crypto?.randomUUID?.() ?? `view-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const call = async (name, args) => {
    const result = await host.callTool(name, args);
    const error = resultError(result);

    if (error) {
      throw new Error(error);
    }

    return result.structuredContent ?? {};
  };

  // --- Loading ---

  const loadPlaces = async () => {
    if (!host || !state.order) {
      return;
    }

    state.places = { ...state.places, status: "loading", error: null };
    render();

    try {
      const [locations, workspace] = await Promise.all([call("list_locations", {}), call("get_workspace", {})]);

      state.places = {
        status: "ready",
        choices: locationChoices(locations.items),
        defaultLocationId: workspace.defaultLocationId ?? null,
        error: null
      };
    } catch (error) {
      state.places = {
        status: "error",
        choices: [],
        defaultLocationId: null,
        error: error instanceof Error ? error.message : "The storage locations could not be loaded."
      };
    }

    state.rows = openRows(state.order, state.places);
    render();
  };

  const reloadOrder = async () => {
    try {
      const order = await call("get_purchase_order", { orderId: state.order.id });

      if (isPurchaseOrder(order)) {
        const kept = new Map(state.rows.map((row) => [row.itemId, row]));

        state.order = order;
        // Lines still open keep what the user entered; received ones leave the list.
        state.rows = openRows(order, state.places).map((row) => {
          const before = kept.get(row.itemId);
          const result = state.results.get(row.itemId);

          return before && result?.status === "error" ? { ...row, quantity: before.quantity, gone: before.gone, locationId: before.locationId, records: before.records, selected: true } : row;
        });
      }
    } catch {
      // The results below still say what happened; the order shows as it was.
    }
  };

  // --- Receiving ---

  const receive = async () => {
    const chosen = state.rows.filter((row) => row.selected);

    if (chosen.length === 0 || state.receiving) {
      return;
    }

    state.receiving = true;

    for (const row of chosen) {
      state.results.set(row.itemId, { status: "receiving" });
    }

    render();

    for (const row of chosen) {
      const request = receiveArguments({ orderId: state.order.id, row, timeZone: timeZone(), receivedAt: state.receivedAt, requestId: newRequestId() });

      if (!request.ok) {
        state.results.set(row.itemId, { status: "error", message: request.error });
        continue;
      }

      try {
        const result = await host.callTool("receive_purchase_order_items", request.arguments);
        const error = resultError(result);

        if (error) {
          state.results.set(row.itemId, { status: "error", message: error });
        } else {
          const over = (result.structuredContent?.overDeliveries ?? []).some((entry) => entry.itemId === row.itemId);

          state.results.set(row.itemId, {
            status: "received",
            message: `${row.quantity} received${over ? ", more than was open (over-delivery)" : ""}.`
          });
        }
      } catch (error) {
        state.results.set(row.itemId, {
          status: "error",
          message: error instanceof Error ? error.message : "The line could not be received."
        });
      }

      render();
    }

    await reloadOrder();
    state.receiving = false;
    render();
  };

  // --- Rendering ---

  const updateRow = (itemId, change) => {
    state.rows = state.rows.map((row) => (row.itemId === itemId ? { ...row, ...change } : row));
    render();
  };

  const describeKind = (row) =>
    row.records ? "equipment" : row.addsTo ? `equipment, more of ${row.addsTo}` : "free text, not stocked";

  const recordsChoice = (row, editable) =>
    row.records
      ? el("div", {}, el(
          "select",
          {
            disabled: !editable,
            "aria-label": `Records for ${row.description ?? "the line"}`,
            onchange: (event) => updateRow(row.itemId, { records: event.target.value, selected: true })
          },
          [
            el("option", { value: "EACH", selected: row.records === "EACH" }, "A record for each piece"),
            el("option", { value: "ONE", selected: row.records === "ONE" }, "One record with the quantity")
          ]
        ))
      : null;

  const partCell = (row, editable) =>
    row.partId === null
      ? el("span", {}, [row.description ?? "", el("span", { className: "status" }, ` · ${describeKind(row)}`), recordsChoice(row, editable)])
      : el("span", {}, [
          el("strong", {}, row.catalogNumber ?? ""),
          row.manufacturerName ? el("span", { className: "status" }, ` · ${row.manufacturerName}`) : null,
          row.description ? el("div", { className: "status" }, row.description) : null
        ]);

  const goneCell = (row, editable) =>
    row.partId === null
      ? null
      : el("span", {}, [
          el("input", {
            className: "quantity",
            type: "text",
            inputMode: "decimal",
            value: row.gone,
            disabled: !editable,
            "aria-label": `No longer in stock of ${row.catalogNumber ?? "the line"}`,
            onchange: (event) => updateRow(row.itemId, { gone: event.target.value, selected: true })
          }),
          row.inStock === null ? null : el("div", { className: "status" }, `${row.inStock} in stock now`)
        ]);

  const locationCell = (row, editable) => {
    if (row.partId === null && !row.records) {
      return el("span", { className: "empty" }, "—");
    }

    const choices = state.places.choices;

    return el(
      "select",
      {
        disabled: !editable || choices.length === 0,
        "aria-label": `Location for ${row.catalogNumber ?? row.description ?? "the line"}`,
        onchange: (event) => updateRow(row.itemId, { locationId: event.target.value || null, selected: true })
      },
      [
        el("option", { value: "", selected: !row.locationId }, choices.length === 0 ? "No location can take stock" : "Choose…"),
        ...choices.map((location) =>
          el("option", { value: location.id, selected: location.id === row.locationId }, location.path)
        )
      ]
    );
  };

  const resultCell = (row) => {
    const result = state.results.get(row.itemId);

    if (!result) {
      return isOverDelivery(row)
        ? el("span", { className: "tone-warning" }, "More than is open: an over-delivery")
        : null;
    }

    if (result.status === "receiving") {
      return el("span", { className: "status" }, "Receiving…");
    }

    return el(
      "span",
      { className: result.status === "received" ? "tone-success" : "tone-danger", role: result.status === "error" ? "alert" : "status" },
      result.message
    );
  };

  const receivedList = () => {
    const received = [...state.results.entries()].filter(
      ([itemId, result]) => result.status === "received" && !state.rows.some((row) => row.itemId === itemId)
    );

    if (received.length === 0) {
      return null;
    }

    const items = new Map((state.order.items ?? []).map((item) => [item.id, item]));

    return el("section", {}, [
      el("h2", {}, "Received now"),
      el(
        "ul",
        {},
        received.map(([itemId, result]) => {
          const item = items.get(itemId);
          const name = item?.partId === null ? item?.description : item?.partCatalogNumber;

          return el("li", {}, [el("strong", {}, name ?? itemId), " ", el("span", { className: "tone-success" }, result.message)]);
        })
      )
    ]);
  };

  const render = () => {
    if (state.phase === "waiting") {
      root.replaceChildren(el("div", { className: "message" }, "Loading the purchase order…"));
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

    const order = state.order;
    const receivable = canReceive(order.status);
    const editable = receivable && !state.receiving && state.places.status === "ready";
    const chosen = state.rows.filter((row) => row.selected);
    const showGone = isPast(state.receivedAt);
    const allSelected = state.rows.length > 0 && chosen.length === state.rows.length;

    let notice = null;

    if (!receivable) {
      notice = el(
        "p",
        { className: "status" },
        order.status === "DRAFT"
          ? "This order is a draft: it can be received once it is marked ordered."
          : `This order is ${(STATUS_LABELS[order.status] ?? order.status).toLowerCase()}: nothing more can be received.`
      );
    } else if (state.places.status === "error") {
      notice = el("p", { className: "tone-danger", role: "alert" }, state.places.error);
    } else if (state.rows.length > 0) {
      notice = el(
        "p",
        { className: "status" },
        "Tick the lines that arrived, check each quantity and location, then press Receive. Untouched lines are not received."
      );
    }

    const columns = [
      el("th", { scope: "col" }, el("input", {
        type: "checkbox",
        "aria-label": "All open lines",
        checked: allSelected,
        disabled: !editable || state.rows.length === 0,
        onchange: (event) => {
          state.rows = state.rows.map((row) => ({ ...row, selected: event.target.checked }));
          render();
        }
      })),
      el("th", { scope: "col" }, "Part"),
      el("th", { scope: "col", className: "number" }, "Ordered"),
      el("th", { scope: "col", className: "number" }, "Received"),
      el("th", { scope: "col", className: "number" }, "Open"),
      el("th", { scope: "col", className: "number" }, "Quantity"),
      ...(showGone ? [el("th", { scope: "col", className: "number" }, "No longer in stock")] : []),
      el("th", { scope: "col" }, "Location"),
      el("th", { scope: "col" }, "Result")
    ];

    const rows = state.rows.map((row) =>
      el("tr", {}, [
        el("td", {}, el("input", {
          type: "checkbox",
          "aria-label": `Receive ${row.catalogNumber ?? row.description ?? "the line"}`,
          checked: row.selected,
          disabled: !editable,
          onchange: (event) => updateRow(row.itemId, { selected: event.target.checked })
        })),
        el("td", {}, partCell(row, editable)),
        el("td", { className: "number" }, row.ordered),
        el("td", { className: "number" }, row.received),
        el("td", { className: "number" }, row.open),
        el("td", { className: "number" }, el("input", {
          className: "quantity",
          type: "text",
          inputMode: "decimal",
          value: row.quantity,
          disabled: !editable,
          "aria-label": `Quantity of ${row.catalogNumber ?? row.description ?? "the line"}`,
          onchange: (event) => updateRow(row.itemId, { quantity: event.target.value, selected: true })
        })),
        ...(showGone ? [el("td", { className: "number" }, goneCell(row, editable))] : []),
        el("td", {}, locationCell(row, editable)),
        el("td", {}, resultCell(row))
      ])
    );

    root.replaceChildren(
      el("div", { className: "summary" }, [
        el("strong", {}, order.orderNumber ?? "Purchase order"),
        el("span", { className: "status" }, ` · ${order.supplierName} · ${STATUS_LABELS[order.status] ?? order.status}`),
        order.url ? el("button", { type: "button", className: "link", onclick: () => void host?.openLink(order.url) }, "Open in OhmSweetOhm") : null
      ]),
      ...[notice].filter(Boolean),
      state.rows.length > 0
        ? el("div", { className: "table-wrap" }, el("table", { className: "receive" }, [
            el("thead", {}, el("tr", {}, columns)),
            el("tbody", {}, rows)
          ]))
        : el("div", { className: "message" }, receivable || order.status === "RECEIVED" ? "Every line is received." : "No line is open."),
      receivable && state.rows.length > 0
        ? el("div", { className: "toolbar" }, [
            el("label", {}, [
              "Received date ",
              el("input", {
                type: "datetime-local",
                value: state.receivedAt,
                disabled: !editable,
                onchange: (event) => {
                  state.receivedAt = event.target.value;
                  render();
                }
              })
            ]),
            el(
              "button",
              { type: "button", className: "action", disabled: !editable || chosen.length === 0, onclick: () => void receive() },
              state.receiving ? "Receiving…" : `Receive ${chosen.length} ${chosen.length === 1 ? "line" : "lines"}`
            ),
            state.places.status === "loading" ? el("span", { className: "status" }, "Loading locations…") : null
          ])
        : null,
      receivable && state.rows.length > 0
        ? el(
            "p",
            { className: "status" },
            "Leave the date empty if they arrived now. A past date changes the average cost from now on: what was already used keeps its cost. Pieces no longer in stock count as received, but change neither the stock nor the average cost."
          )
        : null,
      receivedList()
    );
  };

  const takeResult = (result) => {
    const error = resultError(result);
    const order = result?.structuredContent;

    if (error || !isPurchaseOrder(order)) {
      state.phase = "error";
      state.error = error ?? "The result has no purchase order to show.";
      return;
    }

    state.phase = "ready";
    state.error = null;
    state.order = order;
    state.results = new Map();
    state.receiving = false;
    state.receivedAt = "";
    state.rows = openRows(order, state.places);
  };

  render();

  try {
    host = await connect({
      name: "OhmSweetOhm purchase order receiving",
      onToolResult: (result) => {
        takeResult(result);
        render();

        if (host && state.phase === "ready" && canReceive(state.order.status)) {
          void loadPlaces();
        }
      },
      onToolCancelled: () => {
        state.phase = "cancelled";
        render();
      }
    });

    // A result that arrived during the handshake found no host to load the locations with.
    if (state.phase === "ready" && state.places.status === "idle" && canReceive(state.order.status)) {
      void loadPlaces();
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
