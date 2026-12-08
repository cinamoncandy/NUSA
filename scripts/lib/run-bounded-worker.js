"use strict";

const { Worker } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");

function runBoundedWorker(workerPath, workerData, options = {}) {
  const limits = options.limits;
  if (!limits || !Number.isSafeInteger(limits.wallTimeMs) || limits.wallTimeMs < 1 ||
      !Number.isSafeInteger(limits.cpuTimeMs) || limits.cpuTimeMs < 1 ||
      !Number.isSafeInteger(limits.maxOldGenerationSizeMb) || limits.maxOldGenerationSizeMb < 16 ||
      !Number.isSafeInteger(limits.maxYoungGenerationSizeMb) || limits.maxYoungGenerationSizeMb < 8 ||
      !Number.isSafeInteger(limits.pollIntervalMs) || limits.pollIntervalMs < 1) {
    throw new Error("invalid bounded-worker limits");
  }

  const acknowledgement = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(workerPath, {
    workerData: { ...workerData, acknowledgementBuffer: acknowledgement.buffer },
    resourceLimits: {
      maxOldGenerationSizeMb: limits.maxOldGenerationSizeMb,
      maxYoungGenerationSizeMb: limits.maxYoungGenerationSizeMb
    }
  });

  return new Promise((resolve) => {
    const startedAt = performance.now();
    // process.cpuUsage() is process-wide: it includes the parent and worker-thread
    // activity (including GC helpers), not a worker-only CPU counter.
    const cpuStarted = process.cpuUsage();
    let settled = false;
    let workerErrorCode = null;

    const finish = async (outcome) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      try { await worker.terminate(); } catch { /* termination is best effort after a terminal result */ }
      resolve(outcome);
    };

    const watchdog = setInterval(() => {
      const wallTimeMs = performance.now() - startedAt;
      const cpu = process.cpuUsage(cpuStarted);
      const cpuTimeMs = (cpu.user + cpu.system) / 1000;
      if (wallTimeMs >= limits.wallTimeMs) {
        void finish({ status: "RESOURCE_LIMIT", limit: "WALL_TIME", wallTimeMs, cpuTimeMs });
      } else if (cpuTimeMs >= limits.cpuTimeMs) {
        void finish({ status: "RESOURCE_LIMIT", limit: "CPU_TIME", wallTimeMs, cpuTimeMs });
      }
    }, limits.pollIntervalMs);

    worker.on("message", (message) => {
      if (settled || message == null || typeof message !== "object") return;
      if (message.type === "trial-record") {
        try {
          options.onTrialRecord?.(message.payload);
          Atomics.store(acknowledgement, 0, 1);
        } catch {
          Atomics.store(acknowledgement, 0, -1);
        }
        Atomics.notify(acknowledgement, 0);
        return;
      }
      if (message.type === "result") {
        void finish({ status: "COMPLETED", value: message.value });
      } else if (message.type === "resource-limit") {
        void finish({ status: "RESOURCE_LIMIT", limit: message.limit, detail: message.detail });
      } else if (message.type === "failure") {
        void finish({ status: "WORKER_FAILED", failureCode: message.failureCode ?? "WORKER_FAILED" });
      }
    });

    worker.on("error", (error) => {
      workerErrorCode = error?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "MEMORY_HEAP" : "WORKER_FAILED";
    });
    worker.on("exit", (code) => {
      if (settled) return;
      void finish({ status: "WORKER_FAILED", failureCode: workerErrorCode ?? (code === 0 ? "NO_RESULT" : "WORKER_EXITED") });
    });
  });
}

module.exports = { runBoundedWorker };
