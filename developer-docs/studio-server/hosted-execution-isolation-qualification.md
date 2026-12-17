# Measuring hosted execution isolation

Use these checks when changing [worker ownership](hosted-execution-isolation-candidate.md).
Compare direct and isolated execution using the same graph, input, settings,
storage and offered traffic. Include a no-recording baseline, a recorded graph,
a cross-project Subgraph and a burst starting with idle workers.

## Measurement protocol

- Run the load generator separately. Fix CPU, memory, process limits, swap policy,
  worker admission, image version and storage location. Keep startup separate
  from warm response timing.
- Alternate baseline and candidate blocks. Run a baseline against itself to
  quantify noise. Compare time to response headers and the complete body at
  median, p95 and p99. Report rejected and incomplete requests separately.
- Validate output, recording identity, replay and terminal state. A fast result
  with missing recordings, unaccounted work or a new error is a failure.
  Drain pending persistence and physical worker cleanup between comparisons.
- Measure pool growth, resident memory, process count and throttling alongside
  endpoint latency. Exercise cancellation, worker death and shutdown with
  queued and active work. Confirm every slot and memory reservation returns.

## Reference workload

Repeat the comparison with [current sizing](resource-sizing.md). An earlier
recorded-Subgraph exception used two CPUs and 8 GiB per API container and
exceeded the 3 ms p99 target. It applied only to that image and workload.
Do not carry the exception over to another configuration.

## Targeted child-recording commit

Combining final turn release and encoded child submission removed a round trip
but did not demonstrate a reliable latency improvement. Keep the existing
ownership and memory-credit checks. Isolate profiling overhead from ordinary
request measurements before changing the protocol.
