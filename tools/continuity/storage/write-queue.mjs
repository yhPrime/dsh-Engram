/**
 * M0 prototype only: a per-database, in-process single-writer queue for synchronous
 * node:sqlite calls. NOT a production module and NOT cross-process mutual exclusion.
 *
 * enqueue(task) returns a promise for task's own result/rejection. Tasks start in
 * FIFO order and the next task never starts before the previous one settles.
 * A rejected task does not poison the queue. close() rejects new work but lets
 * already accepted tasks finish. Do not await enqueue() from inside a queued task
 * (that re-entrant wait would deadlock).
 */

export class WriteQueueClosedError extends Error {
  constructor(message = 'write queue is closed') {
    super(message)
    this.name = 'WriteQueueClosedError'
  }
}

export class WriteQueue {
  #tail = Promise.resolve()
  #pending = 0
  #maxPending = 0
  #closing = false

  get pending() { return this.#pending }
  get maxPending() { return this.#maxPending }
  get closing() { return this.#closing }

  enqueue(task) {
    if (typeof task !== 'function') return Promise.reject(new TypeError('task must be a function'))
    if (this.#closing) return Promise.reject(new WriteQueueClosedError())
    this.#pending++
    if (this.#pending > this.#maxPending) this.#maxPending = this.#pending
    const result = this.#tail.then(() => task())
    const settled = result.then(
      () => { this.#pending-- },
      () => { this.#pending-- },
    )
    // Keep the chain fulfilled even when a task rejects; the caller still gets
    // the original rejection through `result`, while later tasks remain runnable.
    this.#tail = settled.then(() => undefined, () => undefined)
    return result
  }

  /** Resolves when all currently accepted work has settled (never rejects). */
  drain() { return this.#tail }

  /** Stop accepting work and wait for accepted work to finish. */
  close() {
    this.#closing = true
    return this.#tail
  }
}
