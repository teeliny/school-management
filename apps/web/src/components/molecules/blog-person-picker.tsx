"use client";

import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import type { BlogPerson } from "../../lib/blog";
import { Input } from "../atoms/input";

export interface PickedPerson {
  id: string;
  label: string;
}

export function blogPersonLabel(p: Pick<BlogPerson, "firstName" | "lastName" | "kind" | "detail">): string {
  const name = `${p.firstName} ${p.lastName}`;
  return p.kind === "STUDENT" ? `${name} — student${p.detail ? `, ${p.detail}` : ""}` : `${name} — staff`;
}

/**
 * Searches `/blog/people` (eligible active staff and students only) and
 * picks one or several. Same Radix DropdownMenu + CheckboxItem shape as
 * `StudentMultiCombobox`; picked people are held as `{id, label}` so the
 * trigger keeps their names when a new search replaces the result list.
 */
export function BlogPersonPicker({
  id,
  kind,
  multiple = false,
  value,
  onChange,
  exclude = [],
  max,
  placeholder = "Search by name…",
  disabled,
}: {
  id?: string;
  kind: "STAFF" | "STUDENT" | "ANY";
  multiple?: boolean;
  value: PickedPerson[];
  onChange: (next: PickedPerson[]) => void;
  /** User ids that may not be picked (e.g. the lead editor as a writer). */
  exclude?: string[];
  max?: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const debounced = useDebouncedValue(search, 250);
  const [results, setResults] = useState<BlogPerson[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Radix focuses the menu itself on open (and inside a Dialog that wins over
  // autoFocus), which would send typing to the menu's type-ahead instead of
  // the search box. Focus the box just after Radix has done its own.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    apiFetch<BlogPerson[]>(`/blog/people?kind=${kind}&q=${encodeURIComponent(debounced)}`)
      .then((r) => live && (setResults(r), setError(null)))
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, debounced, kind]);

  const pickedIds = value.map((v) => v.id);
  const full = max !== undefined && value.length >= max;

  function toggle(person: BlogPerson) {
    const label = blogPersonLabel(person);
    if (!multiple) {
      onChange([{ id: person.id, label }]);
      setOpen(false);
      setSearch("");
      return;
    }
    if (pickedIds.includes(person.id)) onChange(value.filter((v) => v.id !== person.id));
    else if (!full) onChange([...value, { id: person.id, label }]);
  }

  return (
    <div>
      <DropdownMenuPrimitive.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch("");
        }}
      >
        <DropdownMenuPrimitive.Trigger asChild>
          <button
            type="button"
            id={id}
            disabled={disabled}
            className={cn(
              "flex w-full items-center justify-between rounded-lg border border-border bg-card-inset px-3 py-2.5 text-left text-[13px] text-foreground",
              "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-muted disabled:cursor-not-allowed disabled:opacity-50",
            )}
          >
            <span className={cn("truncate", value.length === 0 && "text-muted")}>
              {!multiple && value[0] ? value[0].label : multiple && value.length > 0 ? `${value.length} selected` : placeholder}
            </span>
            <ChevronDown className="h-4 w-4 flex-none text-muted" />
          </button>
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content
            align="start"
            sideOffset={4}
            className="z-50 w-[var(--radix-dropdown-menu-trigger-width)] min-w-[260px] rounded-lg border border-border bg-card text-foreground shadow-md"
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <div className="relative border-b border-border p-1.5">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                ref={inputRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder={placeholder}
                className="h-8 pl-8 text-[12.5px]"
              />
            </div>
            <div className="max-h-[250px] overflow-y-auto p-1">
              {error && <p className="px-2 py-1.5 text-[12px] text-danger">{error}</p>}
              {!error && !loading && results.length === 0 && <p className="px-2 py-1.5 text-[12px] text-muted">No one found</p>}
              {results.map((person) => {
                const excluded = exclude.includes(person.id);
                const checked = pickedIds.includes(person.id);
                return (
                  <DropdownMenuPrimitive.CheckboxItem
                    key={person.id}
                    checked={checked}
                    disabled={excluded || (!checked && multiple && full)}
                    onCheckedChange={() => toggle(person)}
                    onSelect={(e) => multiple && e.preventDefault()}
                    className={cn(
                      "relative flex cursor-pointer select-none items-center rounded py-1.5 pl-8 pr-2 text-sm outline-none",
                      "focus:bg-primary focus:text-primary-foreground data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
                    )}
                  >
                    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                      <DropdownMenuPrimitive.ItemIndicator>
                        <Check className="h-4 w-4" />
                      </DropdownMenuPrimitive.ItemIndicator>
                    </span>
                    {blogPersonLabel(person)}
                  </DropdownMenuPrimitive.CheckboxItem>
                );
              })}
              {loading && <p className="px-2 py-1.5 text-center text-[11px] text-muted">Searching…</p>}
            </div>
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>

      {multiple && value.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {value.map((p) => (
            <li key={p.id} className="inline-flex items-center gap-1 rounded-full bg-card-inset px-2.5 py-1 text-[12px]">
              {p.label}
              <button
                type="button"
                aria-label={`Remove ${p.label}`}
                disabled={disabled}
                onClick={() => onChange(value.filter((v) => v.id !== p.id))}
                className="text-muted hover:text-danger"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
