import * as React from "react"

import { cn } from "@/lib/utils"

/* ---------------------------------------------------------------------------
   A section's skeleton: header, body, and the space between them. NOT A BOX.

   IT WAS A PANEL, AND EVERY PAGE WAS A COLUMN OF THEM (ADR-0048). A fill, a radius
   and 24px of padding on all four sides said "these seven things are separate"
   seven times over, cost a chart 48px of width, and left the rows inside to draw a
   second box to be told apart from the first. A heading and the space above it say
   the same thing with nothing drawn: `Page` puts 64px between sections and this puts
   16 under a heading, so what belongs together is what is close together.
--------------------------------------------------------------------------- */

function Card({ className, ...props }: React.ComponentProps<"section">) {
  return (
    <section
      data-slot="card"
      className={cn("flex min-w-0 flex-col gap-4 text-card-foreground", className)}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex flex-col gap-1", className)}
      {...props}
    />
  )
}

/**
 * An `h2`: the page's `h1` is its question, and each section answers a smaller one.
 *
 * It was a `div`, so a reader moving by heading met one heading a page.
 */
function CardTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="card-title"
      className={cn("text-xl font-semibold text-balance", className)}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("min-w-0", className)} {...props} />
}

export { Card, CardHeader, CardTitle, CardContent }
