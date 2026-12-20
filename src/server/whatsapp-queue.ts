import { Queue, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import type { InboundMessage } from "@/lib/whatsapp/parse";
import { captureServerError } from "@/server/monitoring";

const QUEUE_NAME = "taxone-whatsapp-inbound";

type InboundJobPayload = {
  waUserId: string;
  message: Omit<InboundMessage, "timestamp"> & { timestampIso: string };
};

type ProcessorFn = (message: InboundMessage) => Promise<void>;

const globalQueueState = globalThis as unknown as {
  __taxoneInProcessLocks?: Map<string, Promise<void>>;
  __taxoneBullQueue?: Queue<InboundJobPayload> | null;
  __taxoneBullWorker?: Worker<InboundJobPayload> | null;
  __taxoneRedisHealthy?: boolean;
  __taxoneProcessor?: ProcessorFn;
};

const inProcessLocks = (globalQueueState.__taxoneInProcessLocks ??= new Map<string, Promise<void>>());

/**
 * In-process per-user serialized async mutex.
 * Guarantees concurrency=1 per phone number even when REDIS_URL is unset or Redis is unreachable.
 */
export async function runWithPerUserLock<T>(waUserId: string, fn: () => Promise<T>): Promise<T> {
  const key = waUserId || "unknown";
  const prev = inProcessLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  inProcessLocks.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessLocks.get(key) === chained) {
      inProcessLocks.delete(key);
    }
  }
}

function getRedisUrl(): string | null {
  const url = process.env.REDIS_URL?.trim();
  return url && url.length > 0 ? url : null;
}

function ensureBullMq(processor: ProcessorFn): Queue<InboundJobPayload> | null {
  globalQueueState.__taxoneProcessor = processor;
  const redisUrl = getRedisUrl();
  if (!redisUrl) return null;
  if (globalQueueState.__taxoneBullQueue && globalQueueState.__taxoneRedisHealthy !== false) {
    return globalQueueState.__taxoneBullQueue;
  }

  try {
    const queueConnection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
    });
    const workerConnection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
    });

    queueConnection.on("error", (err) => {
      globalQueueState.__taxoneRedisHealthy = false;
      captureServerError(err, { stage: "redis_queue_connection" });
    });
    queueConnection.on("ready", () => {
      globalQueueState.__taxoneRedisHealthy = true;
    });
    workerConnection.on("error", (err) => {
      globalQueueState.__taxoneRedisHealthy = false;
      captureServerError(err, { stage: "redis_worker_connection" });
    });

    const queue = new Queue<InboundJobPayload>(QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });

    // Concurrency=1 per phone enforced via runWithPerUserLock inside worker,
    // while worker itself processes across different users cleanly.
    const worker = new Worker<InboundJobPayload>(
      QUEUE_NAME,
      async (job: Job<InboundJobPayload>) => {
        const proc = globalQueueState.__taxoneProcessor;
        if (!proc) return;
        const msg: InboundMessage = {
          ...job.data.message,
          timestamp: new Date(job.data.message.timestampIso),
        };
        await runWithPerUserLock(job.data.waUserId, () => proc(msg));
      },
      {
        connection: workerConnection,
        concurrency: 8,
      },
    );

    worker.on("failed", (job, err) => {
      captureServerError(err, {
        stage: "bullmq_worker",
        wamid: job?.data?.message?.waMessageId,
      });
    });

    globalQueueState.__taxoneBullQueue = queue;
    globalQueueState.__taxoneBullWorker = worker;
    globalQueueState.__taxoneRedisHealthy = true;
    return queue;
  } catch (err) {
    globalQueueState.__taxoneRedisHealthy = false;
    captureServerError(err, { stage: "bullmq_init" });
    return null;
  }
}

export type EnqueueResult = {
  mode: "bullmq" | "in_process_mutex";
  jobId?: string;
};

/**
 * Enqueues an inbound WhatsApp message keyed by waUserId (concurrency=1 per user).
 * Uses BullMQ + Redis when REDIS_URL is configured and reachable; otherwise falls back
 * seamlessly to the in-process per-user async mutex so messages are still serialized and never dropped.
 */
export async function enqueueWhatsAppInbound(
  waUserId: string,
  message: InboundMessage,
  processor: ProcessorFn,
): Promise<EnqueueResult> {
  const queue = ensureBullMq(processor);
  if (queue && globalQueueState.__taxoneRedisHealthy !== false) {
    try {
      const payload: InboundJobPayload = {
        waUserId,
        message: {
          waMessageId: message.waMessageId,
          from: message.from,
          profileName: message.profileName,
          content: message.content,
          timestampIso: message.timestamp.toISOString(),
        },
      };
      const job = await queue.add("inbound:" + waUserId, payload, {
        jobId: message.waMessageId || undefined,
      });
      return { mode: "bullmq", jobId: job.id };
    } catch (err) {
      globalQueueState.__taxoneRedisHealthy = false;
      captureServerError(err, { stage: "bullmq_enqueue_fallback", wamid: message.waMessageId });
    }
  }

  await runWithPerUserLock(waUserId, () => processor(message));
  return { mode: "in_process_mutex" };
}
