// Class strings and glyphs shared by the panel. The host's theme tokens
// (bg-state-hover, border-input, ring-ring, …) keep it matching light and dark.
import type { ReactNode } from "react";

const BUTTON = "inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
export const primaryButton = `${BUTTON} bg-foreground text-background hover:bg-foreground/90`;
export const outlineButton = `${BUTTON} border border-input hover:bg-state-hover`;
export const ghostButton = `${BUTTON} hover:bg-state-hover`;
export const fieldClass = "h-7 w-full rounded-md border border-input bg-transparent px-2 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Glyph({ className = "size-3.5", children }: { className?: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {children}
    </svg>
  );
}

export const GlobeIcon = () => (
  <Glyph><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></Glyph>
);
export const FolderIcon = () => (
  <Glyph><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></Glyph>
);
export const SearchIcon = () => (
  <Glyph className="size-3.5"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></Glyph>
);
export const CheckIcon = () => (
  <Glyph className="size-3"><path d="M20 6 9 17l-5-5" /></Glyph>
);
export const AlertIcon = () => (
  <Glyph className="mt-px size-3.5 shrink-0"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></Glyph>
);
export const SpinnerIcon = () => (
  <Glyph className="size-3 motion-safe:animate-spin"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></Glyph>
);
