// The build pick list view (#360, ADR 0033): what a `get_build_pick_list` call returned — the parts
// to gather for a build and where from — grouped by part, with each part's designators, and a tick
// for each designator as it is placed.
//
// - Per part: manufacturer, catalog number, category, and per storage location the quantity to pick
//   and the designators it goes to, per physical unit when the build makes more than one.
// - Progress: placed of total, per part and for the whole build.
// - Ticking a designator assembles it through `assemble_build_designator` — the tool behind the
//   app's own **Assemble** on a build's designator — so the tick is recorded in OSO, with that
//   tool's effects and nothing more: the part is issued from its source location, its reservation
//   released, and the last one completes the build. The view adds no build state of its own, and
//   a tick cannot be taken back, as an assembled designator cannot in the app.
//
// The pick list carries no designators, so the view reads them: `get_build_assembly_list` for a
// started build (one entry per designator and unit, with the id the assemble tool takes), and
// `get_build` for a build still being allocated (its lines' designators; nothing can be ticked
// before the build is started). Every call goes through the host as the connection's caller, in
// the call's own workspace, so the tools' permissions and rules apply unchanged; the view adds none.
//
// The pure part (`OsoBuildPickList`) runs without a page, so the unit and integration tests can
// load it; the page part starts only where there is a document.

const { compareValues, connect, el, resultError } = globalThis.OsoMcpView;

/** States whose designators can be assembled (`assemble_build_designator`). */
const TICKABLE_STATES = ["STARTED", "IN_PROGRESS"];

const canTick = (buildState) => TICKABLE_STATES.includes(buildState);

/** The code of a tool's error result (`{ error: { code } }` in its text), or null. */
const errorCode = (result) => {
  if (!result?.isError) {
    return null;
  }

  const text = result.content?.find((block) => block.type === "text")?.text ?? "";

  try {
    return JSON.parse(text)?.error?.code ?? null;
  } catch {
    return null;
  }
};

const locationKey = (locationId) => locationId ?? "";

/**
 * The parts to show, sorted by catalog number, each with its locations sorted by path.
 *
 * - With `assemblyList` (a started build): built from its entries, one tick per designator and
 *   unit, grouped by part, then by source location, then by unit.
 * - Without it: from the pick list's own entries (quantity to pick and already assembled); with
 *   `buildLines` (`get_build`'s lines, for a build still being allocated) each location names the
 *   designators of the lines that allocate the part from there.
 *
 * Every part: `{ partId, catalogNumber, manufacturerName, categoryName, total, placed, locations }`;
 * every location: `{ locationId, locationPath, total, placed, units, designators }` — `units` is
 * `[{ unitIndex, designators: [{ assignmentId, designator, assembled }] }]` when there are ticks,
 * else null; `designators` is the lines' designators as text when known, else null.
 */
const pickParts = ({ pickList, assemblyList = null, buildLines = null }) => {
  const parts = new Map();

  const partFor = (part, categoryName) => {
    if (!parts.has(part.id)) {
      parts.set(part.id, {
        partId: part.id,
        catalogNumber: part.catalogNumber,
        manufacturerName: part.manufacturerName,
        categoryName: categoryName ?? null,
        total: 0,
        placed: 0,
        locations: new Map()
      });
    }

    return parts.get(part.id);
  };

  const locationFor = (part, locationId, locationPath) => {
    const key = locationKey(locationId);

    if (!part.locations.has(key)) {
      part.locations.set(key, { locationId, locationPath, total: 0, placed: 0, units: null, designators: null });
    }

    return part.locations.get(key);
  };

  if (assemblyList) {
    for (const unit of assemblyList.units ?? []) {
      for (const entry of unit.entries ?? []) {
        if (!entry.part) {
          continue;
        }

        const part = partFor(
          { id: entry.part.id, catalogNumber: entry.part.catalogNumber, manufacturerName: entry.part.manufacturerName },
          entry.categoryName
        );
        const location = locationFor(part, entry.sourceLocation?.id ?? null, entry.sourceLocation?.path ?? null);

        location.units ??= [];

        let row = location.units.find((candidate) => candidate.unitIndex === unit.unitIndex);

        if (!row) {
          row = { unitIndex: unit.unitIndex, designators: [] };
          location.units.push(row);
        }

        row.designators.push({ assignmentId: entry.assignmentId, designator: entry.designator, assembled: entry.assembled });
        location.total += 1;
        part.total += 1;

        if (entry.assembled) {
          location.placed += 1;
          part.placed += 1;
        }
      }
    }
  } else {
    for (const group of pickList.groups ?? []) {
      for (const entry of group.entries ?? []) {
        const part = partFor(
          { id: entry.partId, catalogNumber: entry.catalogNumber, manufacturerName: entry.manufacturerName },
          entry.categoryName
        );
        const location = locationFor(part, group.locationId, group.locationPath);

        location.total += entry.totalQuantity;
        location.placed += entry.assembledQuantity;
        part.total += entry.totalQuantity;
        part.placed += entry.assembledQuantity;

        if (buildLines) {
          const designators = buildLines
            .filter((line) =>
              (line.allocations ?? []).some(
                (allocation) =>
                  allocation.part?.id === entry.partId &&
                  locationKey(allocation.sourceLocation?.id ?? null) === locationKey(group.locationId)
              )
            )
            .map((line) => line.designators);

          location.designators = designators.length > 0 ? designators.join(", ") : null;
        }
      }
    }
  }

  return [...parts.values()]
    .map((part) => ({
      ...part,
      locations: [...part.locations.values()]
        .map((location) => ({
          ...location,
          units: location.units ? [...location.units].sort((a, b) => a.unitIndex - b.unitIndex) : null
        }))
        .sort((a, b) => compareValues(a.locationPath, b.locationPath))
    }))
    .sort(
      (a, b) =>
        compareValues(a.catalogNumber, b.catalogNumber) || compareValues(a.manufacturerName, b.manufacturerName)
    );
};

/** Placed of total over the parts shown. */
const progress = (parts) =>
  parts.reduce((sum, part) => ({ placed: sum.placed + part.placed, total: sum.total + part.total }), {
    placed: 0,
    total: 0
  });

/** The arguments of the `assemble_build_designator` call that records one tick. */
const assembleArguments = ({ buildId, assignmentId }) => {
  if (!buildId || !assignmentId) {
    return { ok: false, error: "The designator cannot be identified." };
  }

  return { ok: true, arguments: { buildId, assignmentId } };
};

/** The assembly list with one designator marked assembled (it is, in OSO); the rest unchanged. */
const markAssembled = (assemblyList, assignmentId) => ({
  ...assemblyList,
  units: (assemblyList.units ?? []).map((unit) => ({
    ...unit,
    entries: (unit.entries ?? []).map((entry) =>
      entry.assignmentId === assignmentId ? { ...entry, assembled: true } : entry
    )
  }))
});

/** Whether a pick list result has the shape the view shows. */
const isPickList = (value) => Boolean(value && typeof value.id === "string" && Array.isArray(value.groups));

globalThis.OsoBuildPickList = Object.freeze({
  canTick,
  errorCode,
  pickParts,
  progress,
  assembleArguments,
  markAssembled,
  isPickList
});

const PART_FILTERS = [
  { value: "open", label: "To place" },
  { value: "all", label: "All parts" }
];

const STATE_LABELS = {
  ALLOCATING: "Allocating",
  STARTED: "Started",
  IN_PROGRESS: "In progress",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled"
};

const start = async () => {
  const root = document.getElementById("root");

  const state = {
    phase: "waiting", // waiting → ready | error | cancelled
    error: null,
    pickList: null,
    buildState: null,
    /** `get_build_assembly_list`'s result (started builds) or `get_build`'s lines (allocating). */
    details: { status: "idle", assemblyList: null, buildLines: null, error: null },
    filter: "open",
    /** By assignment id: `{ status: "saving" | "error", error? }`. */
    ticking: new Map(),
    completed: false
  };

  let host = null;

  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  // --- Loading designators ---

  const loadDetails = async () => {
    if (!host || !state.pickList) {
      return;
    }

    const buildId = state.pickList.id;
    const started = canTick(state.buildState) || state.buildState === "COMPLETED";

    state.details = { ...state.details, status: "loading", error: null };
    render();

    try {
      const call = async (name, args) => {
        const result = await host.callTool(name, args);
        const error = resultError(result);

        if (error) {
          throw new Error(error);
        }

        return result.structuredContent ?? {};
      };

      if (started) {
        const data = await call("get_build_assembly_list", { buildId });

        state.details = { status: "ready", assemblyList: data, buildLines: null, error: null };
        state.buildState = data.state ?? state.buildState;
      } else {
        // get_build answers its lines a page at a time (#526): read them all.
        const lines = [];
        let cursor = null;
        let data = {};

        do {
          data = await call("get_build", { buildId, pageSize: 100, ...(cursor ? { cursor } : {}) });
          lines.push(...(data.lines ?? []));
          cursor = data.nextCursor ?? null;
        } while (cursor);

        state.details = { status: "ready", assemblyList: null, buildLines: lines, error: null };
        state.buildState = data.state ?? state.buildState;
      }
    } catch (error) {
      state.details = {
        status: "error",
        assemblyList: state.details.assemblyList,
        buildLines: state.details.buildLines,
        error: error instanceof Error ? error.message : "The build's designators could not be loaded."
      };
    }

    render();
  };

  // --- Ticking ---

  const tick = async (assignmentId) => {
    const request = assembleArguments({ buildId: state.pickList?.id, assignmentId });

    if (!request.ok) {
      state.ticking.set(assignmentId, { status: "error", error: request.error });
      render();
      return;
    }

    state.ticking.set(assignmentId, { status: "saving" });
    render();

    try {
      const result = await host.callTool("assemble_build_designator", request.arguments);
      const error = resultError(result);

      // Assembled meanwhile (in the app, or by another call): it is placed, which is what the tick says.
      if (!error || errorCode(result) === "designator-already-assembled") {
        state.ticking.delete(assignmentId);
        state.details = { ...state.details, assemblyList: markAssembled(state.details.assemblyList, assignmentId) };

        if (!error) {
          state.buildState = result.structuredContent?.state ?? state.buildState;
          state.completed = state.completed || result.structuredContent?.completed === true;
        }
      } else {
        state.ticking.set(assignmentId, { status: "error", error });
      }
    } catch (error) {
      state.ticking.set(assignmentId, {
        status: "error",
        error: error instanceof Error ? error.message : "The designator could not be recorded as placed."
      });
    }

    render();
  };

  // --- Rendering ---

  const progressBar = ({ placed, total }) =>
    el("span", { className: "progress" }, [
      el("progress", { max: Math.max(total, 1), value: placed, "aria-label": `${placed} of ${total} placed` }),
      el("span", { className: "status" }, `${placed} / ${total}`)
    ]);

  const designatorTick = (designator, tickable) => {
    const ticking = state.ticking.get(designator.assignmentId);
    const saving = ticking?.status === "saving";

    return el("label", { className: `tick${designator.assembled ? " done" : ""}` }, [
      el("input", {
        type: "checkbox",
        checked: designator.assembled || saving,
        disabled: designator.assembled || saving || !tickable,
        onchange: (event) => {
          if (event.target.checked) {
            void tick(designator.assignmentId);
          }
        }
      }),
      designator.designator
    ]);
  };

  const locationRow = (location, multipleUnits, tickable) => {
    const errors = (location.units ?? [])
      .flatMap((unit) => unit.designators)
      .map((designator) => state.ticking.get(designator.assignmentId))
      .filter((ticking) => ticking?.status === "error");

    let designators;

    if (location.units) {
      designators = el(
        "div",
        { className: "units" },
        location.units.map((unit) =>
          el("div", { className: "unit" }, [
            multipleUnits ? el("span", { className: "unit-label" }, `Unit ${unit.unitIndex}`) : null,
            ...unit.designators.map((designator) => designatorTick(designator, tickable))
          ])
        )
      );
    } else if (location.designators) {
      designators = el("span", {}, location.designators);
    } else {
      designators = el("span", { className: "empty" }, state.details.status === "loading" ? "…" : "—");
    }

    return el("tr", {}, [
      el("td", {}, location.locationId === null ? el("span", { className: "badge warning" }, "Incoming") : location.locationPath),
      el("td", { className: "number" }, String(location.total)),
      el("td", {}, [
        designators,
        ...errors.map((ticking) => el("div", { className: "tone-danger", role: "alert" }, ticking.error))
      ]),
      el("td", { className: "number" }, `${location.placed} / ${location.total}`)
    ]);
  };

  const partBlock = (part, multipleUnits, tickable) =>
    el("tbody", { className: "part" }, [
      el("tr", { className: "part-head" }, [
        el("th", { scope: "rowgroup", colSpan: 3 }, [
          el("strong", {}, part.catalogNumber),
          el("span", { className: "status" }, ` · ${part.manufacturerName}`),
          part.categoryName ? el("span", { className: "status" }, ` · ${part.categoryName}`) : null,
          part.total > 0 && part.placed === part.total ? el("span", { className: "badge success" }, "placed") : null
        ]),
        el("td", { className: "number" }, progressBar(part))
      ]),
      ...part.locations.map((location) => locationRow(location, multipleUnits, tickable))
    ]);

  const notice = () => {
    if (state.completed) {
      return el("p", { className: "tone-success", role: "status" }, "Every designator is placed: the build is completed and its output part received.");
    }

    if (state.details.status === "error") {
      return el("p", { className: "tone-danger", role: "alert" }, state.details.error);
    }

    if (canTick(state.buildState)) {
      return el(
        "p",
        { className: "status" },
        "Tick a designator once it is placed. Each tick assembles it in OhmSweetOhm: its part is taken from that location's stock, and it cannot be unticked."
      );
    }

    if (state.buildState === "ALLOCATING") {
      return el(
        "p",
        { className: "status" },
        "The build is still being allocated: this is what to gather. Designators can be ticked once it is started."
      );
    }

    return null;
  };

  const render = () => {
    if (state.phase === "waiting") {
      root.replaceChildren(el("div", { className: "message" }, "Loading the pick list…"));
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

    const pickList = state.pickList;
    const parts = pickParts({
      pickList,
      assemblyList: state.details.assemblyList,
      buildLines: state.details.buildLines
    });
    const shown = state.filter === "open" ? parts.filter((part) => part.placed < part.total) : parts;
    const multipleUnits = pickList.targetQuantity > 1;
    const tickable = canTick(state.buildState) && state.details.assemblyList !== null;

    root.replaceChildren(
      el("div", { className: "summary" }, [
        el("strong", {}, `${pickList.designName} rev ${pickList.revisionNumber}`),
        el("span", { className: "status" }, `× ${pickList.targetQuantity} · ${STATE_LABELS[state.buildState] ?? state.buildState}`),
        progressBar(progress(parts))
      ]),
      ...[notice()].filter(Boolean),
      el("div", { className: "toolbar" }, [
        el(
          "span",
          { className: "segmented", role: "group", "aria-label": "Parts" },
          PART_FILTERS.map((option) =>
            el(
              "button",
              {
                type: "button",
                className: `action small${option.value === state.filter ? " selected" : ""}`,
                "aria-pressed": option.value === state.filter,
                onclick: () => {
                  state.filter = option.value;
                  render();
                }
              },
              option.label
            )
          )
        ),
        el("span", { className: "status" }, `${shown.length} of ${plural(parts.length, "part")}`),
        el(
          "button",
          {
            type: "button",
            className: "action small",
            disabled: state.details.status === "loading",
            onclick: () => void loadDetails()
          },
          state.details.status === "loading" ? "Refreshing…" : "Refresh"
        )
      ]),
      shown.length > 0
        ? el(
            "div",
            { className: "table-wrap" },
            el("table", { className: "pick-list" }, [
              el(
                "thead",
                {},
                el("tr", {}, [
                  el("th", { scope: "col" }, "Location"),
                  el("th", { scope: "col", className: "number" }, "Pick"),
                  el("th", { scope: "col" }, multipleUnits ? "Designators per unit" : "Designators"),
                  el("th", { scope: "col", className: "number" }, "Placed")
                ])
              ),
              ...shown.map((part) => partBlock(part, multipleUnits, tickable))
            ])
          )
        : el("div", { className: "message" }, parts.length === 0 ? "The build has nothing to pick." : "Every part is placed.")
    );
  };

  const takeResult = (result) => {
    const error = resultError(result);
    const pickList = result?.structuredContent;

    if (error || !isPickList(pickList)) {
      state.phase = "error";
      state.error = error ?? "The result has no pick list to show.";
      return;
    }

    state.phase = "ready";
    state.error = null;
    state.pickList = pickList;
    state.buildState = pickList.state;
    state.details = { status: "idle", assemblyList: null, buildLines: null, error: null };
    state.ticking = new Map();
    state.completed = false;
  };

  render();

  try {
    host = await connect({
      name: "OhmSweetOhm build pick list",
      onToolResult: (result) => {
        takeResult(result);
        render();

        if (host && state.phase === "ready") {
          void loadDetails();
        }
      },
      onToolCancelled: () => {
        state.phase = "cancelled";
        render();
      }
    });

    // A result that arrived during the handshake found no host to load the designators with.
    if (state.phase === "ready" && state.details.status === "idle") {
      void loadDetails();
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
