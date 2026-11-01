import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const badgeVariants = cva("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3", {
  variants: {
    variant: {
      neutre: "bg-muted text-text-2 border border-border",
      primaire: "bg-primary-soft text-primary",
      succes: "bg-success-soft text-success",
      alerte: "bg-warning-soft text-warning",
      danger: "bg-danger-soft text-danger",
      info: "bg-info-soft text-info",
      violet: "bg-violet-soft text-violet",
      /** Tout ce qui vient d'un simulateur porte ce badge : jamais confondu avec du réel. */
      simulation: "bg-violet-soft text-violet border border-dashed border-violet/60",
    },
  },
  defaultVariants: { variant: "neutre" },
});

export function Badge({ className, variant, ...p }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...p} />;
}
