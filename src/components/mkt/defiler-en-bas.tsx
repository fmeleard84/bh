"use client";

import { useEffect, useRef } from "react";

/** Amène la conversation au dernier message à l'ouverture, puis à chaque nouveau message. */
export function DefilerEnBas({ n }: { n: number }) {
  const ancre = useRef<HTMLDivElement>(null);
  const vu = useRef(0);
  useEffect(() => {
    if (n !== vu.current) {
      ancre.current?.scrollIntoView({ behavior: vu.current ? "smooth" : "auto", block: "end" });
      vu.current = n;
    }
  }, [n]);
  return <div ref={ancre} className="scroll-mb-48" />;
}
