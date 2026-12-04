# API contract

Docker serves the built UI and API at one origin (default `http://localhost:8080`).
`GET /ready` returns 200 only after the Gunicorn entrypoint validates artifacts and
warms both encoders; otherwise it returns the JSON error envelope with HTTP 503.
`GET /health` remains the lightweight liveness endpoint. See [Docker setup](DOCKER.md).

The current runnable contract is documented in [API_docs.md](API_docs.md).
This replaces the earlier draft that used a `status` field.

- `POST /search/image` and `POST /api/v1/search/image` accept one multipart
  `image` file. By default they return every product with raw cosine similarity
  strictly above 0.65, highest first. Supplying `top_k` (1–50) requests the
  nearest products regardless of the cutoff.
- JSON envelope: `{ "success": boolean, "data": array | null, "error": string | null }`.
- Product: `{ "product_id": string, "image_url": string, "similarity_score": number }`.
- Relative image URLs resolve through the backend or the Vite `/dataset2` proxy.
- `POST /search/text` and `POST /api/v1/search/text` accept JSON with flat fields
  `query`, `top_k`, `offset`, `gender`, `category`, and `color`. At least the query or one filter
  must be nonempty. `top_k` accepts integers from 1 to 50 and defaults to 10.
  With a nonnegative integer `offset`, the response includes the total number of
  matching products in `total`. The UI requests eight at a time with offsets 0, 8, 16 and so on.
  A nonempty query requires a raw cosine similarity above 0.28. Both the page
  and its total use this cutoff together with the selected metadata filters.
- Text results add metadata (`name`, `gender`, `category`, `color`, `usage`,
  `master_category`, `sub_category`) and `match_type: "semantic"`.
  Filters use case-insensitive exact AND matching before selecting top-k.
- Filter-only requests return `match_type: "metadata"` and
  `similarity_score: null`, ordered by string product ID. Empty results use
  HTTP 200 with `data: []`; invalid requests use the documented error envelope.
- `GET /products/<product_id>/related` and its `/api/v1` alias accept optional
  query `top_k` (1–50, default 8). Results reuse the product metadata/score shape,
  add `source_product_id`, and use `match_type: "complementary"`.
  Candidates must satisfy the backend category/gender rules, and exclude the
  source item, before top-k selection. The score is image-vector cosine.
- Unknown source IDs return 404; unsupported source categories or no eligible
  candidates return 200 with an empty array. Invalid/duplicate/unknown query
  parameters return 400. See [the rules and examples](API_docs.md).
- Successful search responses include `X-Search-Cache` (`MISS`, `HIT`,
  `COALESCED`, or `BYPASS`). JSON shapes and validation rules are unchanged.
  Cache defaults are 256 entries / 300 seconds per application instance;
  see [cache configuration and invalidation](API_docs.md#search-result-cache-and-performance-verification).
