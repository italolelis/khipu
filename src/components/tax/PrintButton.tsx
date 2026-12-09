"use client";

/* The printout's one piece of client code (#51): open the browser's print dialog,
   which is also how the reader gets a PDF. No server-side rendering of one. */

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PrintButton() {
  return (
    <Button size="sm" onClick={() => window.print()}>
      <Printer className="size-3.5" aria-hidden />Print or save as PDF
    </Button>
  );
}
