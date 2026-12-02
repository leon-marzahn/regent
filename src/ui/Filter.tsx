"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./Icon";

export function FilterChip({
  label,
  value,
  mono,
  onClear,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onClear: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClear}
      title={`Stop filtering by ${label.toLowerCase()}`}
      className="flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-accent-ring bg-accent-soft py-0.5 pl-2.5 pr-1.5 text-xs text-accent-text hover:bg-surface-2 max-md:min-h-10"
    >
      <span className="text-text-muted">{label}</span>
      <span className={cn("min-w-0 truncate", mono && "font-mono")}>{value}</span>
      <Icon name="close" size={14} />
    </button>
  );
}

export function FilterRow({
  selected,
  onToggle,
  title,
  children,
}: {
  selected: boolean;
  onToggle: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={title}
      aria-pressed={selected}
      className={cn(
        "col-span-full -mx-1 grid grid-cols-subgrid items-center rounded px-1 py-1 text-left hover:bg-surface-2 max-md:min-h-10",
        selected && "bg-accent-soft ring-1 ring-inset ring-accent-ring",
      )}
    >
      {children}
    </button>
  );
}
