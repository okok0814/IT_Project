# Fashion Search API

Local backend: `http://localhost:5000`. Start with `python -m src.backend.app`.
The runnable app is Flask; previous FastAPI notebook experiments are historical.
For the Docker package, use `http://localhost:8080` through Nginx instead; see
[installation and run instructions](DOCKER.md). The backend port stays internal.

JSON responses use the Week 6 envelope:

```json
{"success": true, "data": [], "error": null}
```

Errors use `success: false`, `data: null`, and a human-readable `error` string.
HTTP errors such as 404, 405 and 413 also use this envelope. Image file responses
are binary, not JSON.

## POST /search/image

Alias: `POST /api/v1/search/image` (used by the frontend).

Send `multipart/form-data`:

| Field | Type | Rule |
| --- | --- | --- |
| image | file | Exactly one file, required |
| top_k | integer | Optional. Values from 1 to 50 request a fixed number of nearest products. |

Only these fields are accepted by image search. Metadata filters are supported
by the text-search endpoint described below.

With only the image field, the backend returns every product with raw cosine
similarity strictly above 0.65, highest first. Equal scores use catalog row order.
The frontend uploads the image once and displays eight matches per page.
An image with no qualifying products returns HTTP 200 with `data: []`.

Allowed extensions: `.jpg`, `.jpeg`, `.png`, `.webp` (case insensitive).
The MIME type and decoded file format must agree with the extension. Missing
MIME or `application/octet-stream` is accepted only if the actual image validates.
The server verifies and fully decodes image contents, applies EXIF orientation,
composites alpha on white, and converts to RGB before encoding.

Limits: image bytes ≤ 10 × 1024 × 1024; pixels ≤ 25,000,000. Animated images
are rejected. Total multipart request limit is 10 MiB + 64 KiB for headers and
fields; oversized requests are rejected before inference. Uploaded files are
not retained by the application (the multipart parser may spool temporarily).

```powershell
curl.exe -F "image=@data/d1/sample_images/10180.jpg" -F "top_k=5" http://localhost:5000/search/image
```

Example schema (illustrative score):

```json
{
  "success": true,
  "data": [
    {"product_id": "10180", "image_url": "/dataset2/images/10180.jpg", "similarity_score": 0.98}
  ],
  "error": null
}
```

The example explicitly requests the five nearest products regardless of score.
Omit `-F "top_k=5"` to retrieve all matches above 0.65. Scores are cosine
similarities in the range `[-1, 1]`.
The model/index load once per process. The service validates index dimensions,
row counts, unique IDs, normalized vectors and catalog image availability.
Model files must already exist locally; serving requests never downloads them.

| HTTP | Meaning |
| --- | --- |
| 200 | Search succeeded |
| 400 | Missing/duplicate/empty file, malformed form, invalid top_k, corrupt/truncated image |
| 413 | File/request/pixel limit exceeded |
| 415 | Unsupported, animated or mismatched image format |
| 503 | Model, index, product IDs or catalog images unavailable/incompatible |
| 500 | Unexpected inference failure; details logged on server |

## GET /dataset2/images/\<filename\>

Serves catalog images from `IMAGE_DIR` with traversal-safe directory handling.
Uploads are never saved or served by this route.

## GET /health

```json
{"success": true, "data": {"status": "ok", "model_loaded": false}, "error": null}
```

This checks process liveness, not complete search readiness. `model_loaded`
becomes true after loading.

## GET /ready

The Gunicorn entrypoint validates the local artifacts, loads metadata and runs
both text and image inference before marking the application ready:

```json
{"success": true, "data": {"status": "ready", "model_loaded": true}, "error": null}
```

Before that flag is set, the route returns HTTP 503 with the usual error envelope.
Docker health checks use this route. Invalid artifacts fail worker startup;
they do not produce a healthy deployment. The development entrypoint
`python -m src.backend.app` keeps lazy initialization and does not set this flag,
so its `/ready` remains 503. Test an actual search for end-to-end verification.

## POST /search/text

Alias: `POST /api/v1/search/text` (used by the frontend).

Send an `application/json` object with these **flat** fields:

| Field | Type | Rule |
| --- | --- | --- |
| query | string | Optional, default empty; at most 1,000 characters |
| top_k | integer | Optional, default 10; range 1–50; strings and booleans are rejected |
| offset | integer | Optional, nonnegative; number of ranked products to skip |
| gender | string or null | Optional, at most 100 characters; e.g. `Women` |
| category | string or null | Optional, at most 100 characters; e.g. `Dresses` |
| color | string or null | Optional, at most 100 characters; e.g. `Red` |

At least a nonempty query or one filter is required. Empty/null filters impose
no constraint. Filters are combined with AND, matched exactly after whitespace
normalization and case folding. `category` maps to Dataset 2 **articleType**,
not masterCategory. Color aliases `off-white` and `navy` are accepted.
Unknown values or impossible combinations return HTTP 200 with `data: []`.
Unknown fields (including nested `filters`) return 400 to catch integration mistakes.

```json
{"query":"summer dress","top_k":50,"gender":"Women","category":"Dresses","color":"Red"}
```

```powershell
$body = @{ query = 'summer dress'; top_k = 10; gender = 'Women'; category = 'Dresses'; color = 'Red' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:5000/search/text -ContentType 'application/json; charset=utf-8' -Body $body
```

FashionCLIP encodes the query and ranks the existing image embeddings by cosine
similarity. The tokenizer truncates to the model's context limit (77 tokens for
the current checkpoint). Filters restrict eligible products **before top_k is
selected**. Metadata is joined by product ID, independently of CSV row order.

Each result contains `product_id`, `image_url`, `similarity_score`, `name`,
`gender`, `category`, `color`, `usage`, `master_category`, `sub_category`, and
`match_type`. A nonempty query returns `match_type: "semantic"` and numeric cosine
scores in decreasing order. With only filters, results use string product-ID
ordering, `match_type: "metadata"`, and `similarity_score: null`; no embedding
score is invented. The response envelope is the same as image search.

With `offset` present, the response includes a top-level `total` for the number
of products matching the request across all pages. For a nonempty query, each
product must satisfy the metadata filters and have a raw cosine score above
0.28. The cutoff is applied before rounding scores or selecting a page. If no
product qualifies, the response contains an empty array and a total of zero.
For filter-only browsing, `total` counts all metadata matches. The UI requests
eight products per page, starting with `offset: 0`.

Metadata defaults to `styles.csv` next to the configured `IMAGE_DIR` directory.
Set `METADATA_PATH` (or alias `FASHION_METADATA_PATH`) for another CSV. Accepted
schemas are raw Dataset 2 `id/gender/articleType/baseColour` or normalized
`product_id/gender/category/color`. Optional descriptive columns are included
when available. Malformed-width rows are skipped; missing indexed IDs, duplicate
IDs and incompatible headers cause a configuration error. Image search does not
require the metadata CSV.

| HTTP | Meaning |
| --- | --- |
| 200 | Search succeeded, possibly with no matches |
| 400 | Invalid JSON/object, unknown field, invalid query/filter/top_k, or no search input |
| 413 | JSON request exceeds 16 KiB |
| 415 | Request is not JSON |
| 503 | Model, index, product IDs, images or metadata unavailable/incompatible |
| 500 | Unexpected inference failure; details logged on server |

These checks establish request/filter correctness. They do not establish relevance
quality or Vietnamese-language retrieval accuracy; those require labeled evaluation.

## GET /products/\<product_id\>/related

Alias: `GET /api/v1/products/<product_id>/related` (used by the results panel).
Example: `/api/v1/products/10180/related?top_k=8`.

| Parameter | Rule |
| --- | --- |
| product_id (path) | Existing catalog ID, 1–64 ASCII letters/digits/underscores/hyphens; treated as a string |
| top_k (query) | Optional, default 8; integer from 1 to 50 |

Duplicate `top_k` and unknown query parameters are rejected. Search-page category
and color filters are **not** forwarded here: they describe the source item, while
related products belong to complementary categories.

The backend reconstructs the source product's stored image embedding, selects
candidates using complementary-category and gender constraints, excludes the
source ID, then computes exact cosine top-k within that subset using a per-request
FAISS selector. It does not re-encode the source image
or use text inference. The shared service still loads the checkpoint when first
initialized; this endpoint does not require a new model or index.

The explicit MVP rules live in [related.py](../src/backend/related.py):

| Source group | Eligible target groups |
| --- | --- |
| Tops (Shirts, Tshirts, Tops, Jackets, etc.) | Bottoms or footwear |
| Bottoms (Jeans, Trousers, Shorts, Skirts, etc.) | Tops or footwear |
| Footwear | Tops, bottoms, one-piece outfits or ethnic tops |
| One-piece outfits (Dresses, Jumpsuit, Sarees, etc.) | Footwear, Handbags or Clutches |
| Handbags or Clutches | One-piece outfits, tops or footwear |
| Kurtas or Kurtis | Churidar, Salwar, Patiala, Leggings, Jeans, Trousers or footwear |
| Churidar, Salwar or Patiala | Kurtas, Kurtis or footwear |

See the rule module for the exact Dataset 2 articleType lists. Men/Women sources
allow their own gender label plus Unisex; Unisex sources allow adult Men, Women
and Unisex. Boys and Girls each stay within their own label. This is a documented
catalog heuristic, not inferred personal identity. Unsupported categories (e.g.
Watches or cosmetics), unknown gender labels and no eligible neighbors return
HTTP 200 with `data: []`. There is no unrestricted or same-category fallback.

The usual response envelope contains an array of products with the same metadata
and numeric `similarity_score` as text search, plus `match_type: "complementary"`
and `source_product_id`. Results are sorted by decreasing cosine similarity;
equal scores have no promised ID order. Fewer than top-k are returned when fewer
eligible products exist. Top-k applies across the union of allowed categories,
so there is no per-category quota. Cosine scores are not outfit compatibility
probabilities; the rules only make this a simple baseline for outfit suggestions.

```powershell
Invoke-RestMethod 'http://localhost:5000/products/10180/related?top_k=8'
```

| HTTP | Meaning |
| --- | --- |
| 200 | Related products, possibly an empty array |
| 400 | Invalid ID syntax, invalid/duplicate top_k or unknown query field |
| 404 | Source product ID is not in the index |
| 405 | Method other than GET/HEAD/OPTIONS |
| 503 | Search service, metadata or catalog artifacts unavailable/incompatible |
| 500 | Unexpected retrieval failure; details logged on server |

The existing **YOU MAY ALSO LIKE** panel requests eight results for the first
search result by default. Its **Pair with** selector can choose another item in
the returned result set. Loading, empty and error states remain inside the panel;
retrying or a failed recommendation request preserves the main search results.
Changing the source aborts the earlier request. Direct catalog browsing and empty
search results do not automatically request related products.

## Frontend / CORS

Vite development and preview proxy `/api` and `/dataset2` to `127.0.0.1:5000`.
Set `BACKEND_URL` before starting Vite to change that proxy destination.
For direct API calls, CORS allows `http://localhost:5173` by default; configure
`ALLOWED_ORIGIN` for another frontend origin. The frontend sends browser-generated
multipart boundaries, shows loading/errors, and renders the real returned images.

The teammate's API helper supports `VITE_API_BASE_URL` (backend origin) as an
optional override. Direct calls from `http://127.0.0.1:5173` are also allowed.
Server configuration supports `FASHION_IMAGES_DIR`, `FASHION_INDEX_PATH` and
`MODEL_HF_NAME` as aliases; the primary `IMAGE_DIR`, `INDEX_PATH`, `MODEL_PATH`
variables take precedence. `npm run backend` uses `python -m src.backend.app`;
activate the virtual environment first.

`MODEL_CACHE` overrides the Hugging Face cache directory. Docker mounts it at
`/models/cache` read-only and enables offline model loading. Dataset, index,
IDs and model cache are supplied separately from the container images.

Implementation references: [Flask upload limits](https://flask.palletsprojects.com/en/stable/patterns/fileuploads/)
and [CLIP image features](https://huggingface.co/docs/transformers/model_doc/clip).

## Search result cache and performance verification

Image, text and related-product endpoints share a bounded in-memory result cache
within each Flask application instance. Defaults: `SEARCH_CACHE_SIZE=256` entries
and `SEARCH_CACHE_TTL_SECONDS=300` seconds. Set either value to `0` to disable it.
Size and TTL must be nonnegative, and TTL must be finite. Environment settings
take effect when the backend starts.

`X-Search-Cache` on successful search responses reports:

| Value | Meaning |
| --- | --- |
| `MISS` | This request computed and stored the result |
| `HIT` | Reused a result before its TTL expired |
| `COALESCED` | Waited for an identical request already computing that result |
| `BYPASS` | Cache disabled |

The header is exposed through CORS; the JSON response contract is unchanged.
Only successful result lists, including empty lists, are cached. Errors are never
cached. Validation still happens before lookup, including image format, byte and
pixel limits and decoding checks. Images are keyed by SHA-256 of file bytes and
top-k; uploaded files/pixels are not retained in the cache. Text keys include the
whitespace-normalized query, top-k and all normalized filters; related keys include
source ID and top-k. Route aliases share keys. Different top-k values deliberately
have separate entries.

Entries expire after insertion (hits do not extend TTL); expired entries are
removed at the next lookup and the least recently used entry is evicted when
full. Concurrent identical misses share one computation, while different keys
can proceed independently. Model inference retains its existing lock.

The catalog, metadata and model are a read-only snapshot for the lifetime of the
service. **Restart backend workers after updating these artifacts or category
rules.** TTL alone does not reload artifacts. Each worker has its own cache;
there is no Redis, shared cross-worker cache or public cache-reset endpoint.
Image cache hits still decode uploads, so they cost more than text/related hits.

See [test_report.md](test_report.md) for measured latency, raw logs and limitations,
and [load_test_api.py](../scripts/load_test_api.py) for the workload. The exact
subset search uses [FAISS per-query selectors](https://github.com/facebookresearch/faiss/wiki/Setting-search-parameters-for-one-query).
