"use client";

import { Toaster as Sonner } from "sonner";

export function Toaster() {
  return (
    <Sonner theme="system" position="bottom-right" toastOptions={{
      classNames: { toast: "!bg-elevated !border-border !text-foreground", description: "!text-muted-foreground" },
    }} />
  );
}
