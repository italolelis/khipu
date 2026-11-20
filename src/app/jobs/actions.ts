"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { dismissFinishedJobs } from "@/services/jobs";
import { sessionContext } from "@/services/operation";

/** Clear the finished ones. Running jobs are never removed by this. */
export async function dismissJobs() {
  const scope = await currentScope();
  await dismissFinishedJobs(sessionContext(scope));
  revalidatePath("/"); revalidatePath("/settings");
  return { ok: true as const };
}
