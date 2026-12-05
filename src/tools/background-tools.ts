import type { Tool } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";
import type { BackgroundJobs, BackgroundJobSnapshot } from "./background.ts";

function describe(job: BackgroundJobSnapshot): string {
  const elapsed = Math.max(0, Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000));
  const exit =
    job.exitCode === null
      ? ""
      : `  exit=${job.exitCode}${job.signal ? ` signal=${job.signal}` : ""}`;
  return (
    `Job ${job.id}: ${job.status}${exit}  ${elapsed}s\n` +
    `command: ${job.command}\n` +
    (job.output.length > 0 ? job.output : "(no output yet)")
  );
}

function jobsOf(ctx: Parameters<Tool["execute"]>[1]): BackgroundJobs {
  const jobs = ctx.services?.jobs;
  if (!jobs) throw new Error("Background jobs are not available in this context.");
  return jobs;
}

export const bashOutputTool: Tool = {
  name: "bash_output",
  description:
    "Read the output of a command started with bash run_in_background. " +
    "Set wait to block briefly for new output, and use offset to page through large logs.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      job_id: { type: "string", description: "Job id returned by bash" },
      wait: { type: "number", description: "Milliseconds to wait for new output (max 30000)" },
    },
    required: ["job_id"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.job_id ?? "");
  },
  async execute(args, ctx) {
    const job = await jobsOf(ctx).output(
      stringArg(args, "job_id"),
      Math.min(30_000, Math.max(0, numberArg(args, "wait", 0))),
    );
    return describe(job);
  },
};

export const bashKillTool: Tool = {
  name: "bash_kill",
  description: "Stop a background command and return its final output and status.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      job_id: { type: "string", description: "Job id returned by bash" },
    },
    required: ["job_id"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.job_id ?? "");
  },
  async execute(args, ctx) {
    return describe(await jobsOf(ctx).kill(stringArg(args, "job_id")));
  },
};
