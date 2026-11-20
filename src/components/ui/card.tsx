import * as React from "react"

import { cn } from "@/lib/utils"

/* ---------------------------------------------------------------------------
   A PANEL, NOT AN OUTLINED BOX, and the difference is most of what "clean"
   means here.

   THE MEASUREMENT WAS A SCREENSHOT. Budget stacked four `rounded-xl border`
   boxes — the hero, the assist, the commitments section, the table — with three
   more bordered callouts nested inside the first and a hairline under every one
   of 25 table rows. Nothing on that page was wrong and all of it was noisy,
   because the dominant visual texture was outlines: a reader sees the boxes
   before the numbers.

   WISE WAS THE REFERENCE THE OWNER GAVE, and what it does is almost entirely
   negative: filled surfaces, whitespace for separation, and a border only where
   two things genuinely abut. Its "Transactions" list has no container at all —
   a heading, then rows. Removing `border` and `shadow-sm` here does that to 64
   `Section`s across eleven routes in one edit, because `Section` composes this.

   THE HERO CARD IS SEPARATE AND STAYS A CARD. `ui/page.tsx` draws its own
   `hero-card` with a border, deliberately: it is the one container on a route
   that has to hold a figure and its caveats together so neither can be scrolled
   away from the other. One real card per page, and everything else is content.

   `data-slot="card"` STAYS, and it is not vestigial. Ten browser assertions
   scope to it — "the card containing the table", "the card whose text is
   Monthly returns" — so it is the hook for "this is a section block" rather
   than a claim about a border. Renaming it would be a rename of the concept,
   not of the style.
--------------------------------------------------------------------------- */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "flex flex-col gap-6 rounded-xl bg-card py-6 text-card-foreground",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-2 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("leading-none font-semibold", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-6", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center px-6 [.border-t]:pt-6", className)}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
