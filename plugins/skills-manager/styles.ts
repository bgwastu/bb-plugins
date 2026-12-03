export const buttonClass = "inline-flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-input px-2.5 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45";
export const fieldClass = "min-h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const mutedClass = "text-xs text-muted-foreground";
export const errorClass = "text-sm text-destructive";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
