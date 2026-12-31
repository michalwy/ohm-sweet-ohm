---
name: plan-and-start-build
description: Plan, allocate and start a build of a design in OhmSweetOhm (OSO). Use when the user wants to build, assemble or produce boards of a design, allocate parts to a build, print a pick list, or start, assemble or cancel a build.
---

# Plan, allocate and start a build

A build is a production run of one design revision for a target quantity. It moves through
**Allocating** (a plan: parts are only *allocated*, which reserves nothing), **Started** (the parts
are hard-*reserved*), **In progress** and **Completed** (the output part is received into the
build's output location). It can be **Cancelled**, which releases what it holds.

1. Call `whoami` to see the workspaces you can act in and your permissions in each. When there are
   several, agree with the user which one, and pass its slug as `workspace` in every call. Creating
   and advancing builds needs write access to builds.
2. Call `get_build_create_options`: every design with its revisions (newest first), the output
   part's default location and the workspace's locations. Agree with the user on the design,
   the revision, the target quantity and the output location (the output part's default location,
   else the workspace's default location, else ask).
   A design with `parameters` (a cable's length, say) is built for one set of values, fixed once the
   build exists: agree on them too, and pass them as `parameterValues` in the next two steps
   (`["L=2"]`). Each set of values makes an output part of its own.
3. Optionally check first what is missing with `analyze_shortage`; when parts are short, the
   `buy-design-shortage` skill covers buying them. A shortage does not block creating the build.
4. Create the build with `create_build`. Its bill of materials is frozen into build lines, each
   pre-filled with a suggested allocation from available stock.
5. Read it with `get_build`: its lines, their allocation entries, the candidate parts with their
   stock per location, and warnings for entries that would stop it from starting. Change the
   allocation only when the user asks or a line is not covered, with `set_build_allocations`. It
   replaces the whole build's allocation, so send every line, not only the changed one.
   An entry without a source location plans against incoming stock; the build cannot start until
   that stock is on hand and the entry has a real location.
6. When the user wants it, `get_build_pick_list` lists what to gather from each location.
7. Start the build with `start_build` only when the user asks: it needs every line fully allocated
   from on-hand stock, and turns the allocation into per-unit reservations.
8. While assembling, `assemble_build_designator` assembles one designator of one unit and
   `assemble_build_unit` a whole unit; each issues the parts from their source locations. When the
   wrong part was used, `reassign_build_designator` moves a not yet assembled designator to
   another matching part. The build completes on its own once every unit is assembled.

`cancel_build` releases what a build holds but never reverses designators already assembled.
Ask the user before cancelling or deleting a build.
