# Liquid Decisions local simulation

## Purpose

Exercise Rivet's real Decision AI nodes with d1, d1.1 and d1.3-ultra through local HTTP.
The repo-owned mock in `../mocks/liquid-decisions/default.js` follows the
[hosted model guide](https://docs.liquid.ai/lfm/models/d1), checked 2026-12-13.
It models only the request/answer subset this client exercises, not inference.

## Execution

```sh
postman simulation run postman/simulations/rivet-liquid-decisions.sim.yaml --port 4933 --no-history --output ndjson
yarn workspace @valerypopoff/rivet2-core exec tsx scripts/check-liquid-simulation.mts
```

Wait for the listening event; run listener and client in the same network
context, then stop the listener. Only a dummy key and loopback traffic are used.

## Expected behavior

Each model receives one request with ordered text and image evidence.
Inline d1 and d1.1 exercise Choice, Score and Noul. The Ultra Profile resolves
its Model input and adds a Bounding Box question with an absent target.
The client checks the exact payload, answers, raw usage, cost and key privacy.
The fixture cannot establish live availability, model quality or account pricing.
