# Cloudflare limits that shape the parity work (read 2026-12-14)

Sources: developers.cloudflare.com vectorize/platform/{pricing,limits}, durable-objects/platform/{limits,pricing}, workers/platform/limits, workers-ai/platform/pricing.

- Vectorize is on Workers Free: 5M stored vector dimensions, 30M queried dimensions/month, 100 indexes, up to 1536 dimensions per vector.
- Durable Objects, Free: 100,000 requests/day, 13,000 GB-s/day, 5M rows read and 100,000 rows written per day, 5 GB per account. Per object: the limits table says 10 GB, the FAQ says 1 GB on Free (unresolved). Max row/BLOB 8 MB, max SQL statement 100 KB.
- DO CPU per invocation: the DO page says 30 s default (no plan split) but also "the same per invocation CPU limits as any Workers"; Workers Free is 10 ms per HTTP request. **Unresolved: must be measured on the first real deploy.** Our design assumes 30 s.
- DO wall time: no hard limit while the caller stays connected; a response stream or pending I/O keeps it alive.
- Workers Free: 10 ms CPU per request, 50 subrequests per request, 100 MB request body, no duration limit while the client is connected, 100 Workers, 64 MiB uncompressed script.
- Workers AI Free: 10,000 neurons/day. @cf/baai/bge-m3 costs 1075 neurons per million input tokens (about 9.3M tokens/day free).
