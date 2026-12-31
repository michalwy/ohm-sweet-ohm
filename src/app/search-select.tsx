"use client";

import { useEffect, useMemo } from "react";

import { TreeSelectButton, TreeSelectPanel, useTreeSelect } from "@/app/tree-select";

// The searchable select for a list that is no tree (#856), such as the designs. It looks and works like the
// location select, which stands on the same parts.

export type SearchSelectOption = {
  id: string;
  name: string;
  /** A second text it is found by, shown after the name: a catalog number. */
  detail?: string;
};

export type SearchSelectCopy = {
  /** On the button while nothing is chosen. */
  placeholder: string;
  search: string;
  noMatches: string;
};

/** Those that have every word of the search in their name or detail, in the order given. */
export function filterSearchOptions<Option extends SearchSelectOption>(options: Option[], query: string): Option[] {
  const words = query.toLocaleLowerCase("en").split(/\s+/).filter(Boolean);
  return options.filter(({ name, detail = "" }) => {
    const text = `${name} ${detail}`.toLocaleLowerCase("en");
    return words.every((word) => text.includes(word));
  });
}

export function SearchSelect({
  buttonClassName,
  copy,
  name,
  options,
  selectedId,
  onSelectedIdChange
}: {
  buttonClassName: string;
  copy: SearchSelectCopy;
  /** Starts the ids; a label is for `${name}-button`. */
  name: string;
  options: SearchSelectOption[];
  selectedId: string;
  onSelectedIdChange: (id: string) => void;
}) {
  const buttonId = `${name}-button`;
  const items = useMemo(() => options.map((option) => ({ ...option, parentId: null, children: [] })), [options]);
  const select = useTreeSelect({ items, tree: items, selectedId, filterTree: filterSearchOptions, onSelectedIdChange });
  const { activeId, activeItem, containerRef, isOpen, panelRef, visibleTree } = select;
  const selected = options.find(({ id }) => id === selectedId);

  const handleKeyDown = select.buildHandleKeyDown(() => {
    if (activeItem) select.setSelected(activeItem.id);
  });

  // The search field goes away with the list, after a choice and after Escape, and the focus with it.
  useEffect(() => {
    if (!isOpen) return;
    return () => {
      if (document.activeElement === document.body) document.getElementById(buttonId)?.focus();
    };
  }, [buttonId, isOpen]);

  // The arrow keys may lead to an option outside what is scrolled into sight.
  useEffect(() => {
    if (isOpen) panelRef.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [activeId, isOpen, panelRef]);

  return (
    <div ref={containerRef} className="relative mt-1 flex w-full items-center">
      <TreeSelectButton
        ariaExpanded={isOpen}
        buttonClassName={buttonClassName}
        buttonId={buttonId}
        hasSelection={Boolean(selected)}
        isDialogField
        selectedLabel={selected ? `${selected.name}${selected.detail ? ` (${selected.detail})` : ""}` : copy.placeholder}
        onKeyDown={handleKeyDown}
        onToggle={() => (isOpen ? select.setIsOpen(false) : select.openSelect())}
      />
      {isOpen ? (
        <TreeSelectPanel
          activeId={activeId}
          listboxAriaLabelledby={buttonId}
          panelMinWidth={240}
          panelRef={panelRef}
          panelStyle={select.panelStyle}
          portalTarget={select.portalTarget}
          searchId={`${name}-search`}
          searchLabel={copy.search}
          searchQuery={select.searchQuery}
          onKeyDown={handleKeyDown}
          onSearchChange={(query) => {
            select.setSearchQuery(query);
            // Enter takes the first one found.
            select.setActiveId(query.trim() ? (filterSearchOptions(options, query)[0]?.id ?? "") : selectedId);
          }}
        >
          {visibleTree.length > 0 ? (
            visibleTree.map((option) => (
              <button
                key={option.id}
                aria-selected={option.id === selectedId}
                className={`flex min-h-8 w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] ${
                  option.id === activeId ? "bg-[var(--color-accent-soft)] font-semibold" : "hover:bg-[var(--color-bg-hover)]"
                }`}
                data-active={option.id === activeId || undefined}
                role="option"
                type="button"
                onClick={() => select.setSelected(option.id)}
              >
                <span className="min-w-0 truncate">{option.name}</span>
                {option.detail ? (
                  <span className="ml-auto shrink-0 font-mono text-xs font-normal text-[var(--color-text-muted)]">{option.detail}</span>
                ) : null}
              </button>
            ))
          ) : (
            <p className="px-2 py-6 text-center text-sm text-[var(--color-text-muted)]">{copy.noMatches}</p>
          )}
        </TreeSelectPanel>
      ) : null}
    </div>
  );
}
