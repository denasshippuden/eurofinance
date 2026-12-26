import type { WorkEntry } from "@/lib/work-hours";
import type { Employer } from "@/lib/employers";
import type { WorkHourPayment } from "@/lib/work-management";

export type WorkHoursResource = "entries" | "employers" | "payments";
export async function loadWorkHoursResources(
  loaders:{entries:()=>Promise<WorkEntry[]>;employers:()=>Promise<Employer[]>;payments:()=>Promise<WorkHourPayment[]>},
  handlers:{entries:(rows:WorkEntry[])=>void;employers:(rows:Employer[])=>void;payments:(rows:WorkHourPayment[])=>void;error:(resource:WorkHoursResource,error:unknown)=>void}
) {
  // Deliver each resource as it arrives. Optional modules cannot hide successful time records.
  await Promise.all([
    Promise.resolve().then(loaders.entries).then(handlers.entries,error=>handlers.error("entries",error)),
    Promise.resolve().then(loaders.employers).then(handlers.employers,error=>handlers.error("employers",error)),
    Promise.resolve().then(loaders.payments).then(handlers.payments,error=>handlers.error("payments",error))
  ]);
}
