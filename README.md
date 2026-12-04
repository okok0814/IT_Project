# Fashion Search System

Search a catalog of **44,419 fashion products** with a photo or a written description. Upload a shirt to find visually similar items, type *white office shirt* and filter by color, or select a result to see trousers and shoes that could go with it.

The public demo uses a React frontend on Vercel. Search and product images are available while the team's Docker backend and Cloudflare tunnel are running. [Open the demo](https://kaykaymydu.my) · [See a screenshot from the Docker deployment](logs/20261117-172857Z-deployment/docker-desktop.png)

## Run locally with Docker

Start Docker Desktop in Linux container mode. For the first run, allow about **15.7 GB of downloads** and at least **25 GB of free Docker storage**. Compose installs the catalog, index, and model automatically. A fresh clone can use the defaults without an `.env` file or local dataset paths.

```powershell
git clone https://github.com/okok0814/IT_Project.git
cd IT_Project
docker compose up -d --build
```

To follow the first download, open a second terminal in the repository and run `docker compose logs -f setup`. When `docker compose ps -a` shows `setup` exited with code 0 and both `backend` and `frontend` are healthy, open **[the local application](http://localhost:8080)**. The [readiness endpoint](http://localhost:8080/ready) should report `status: ready` and `model_loaded: true`.

Stop the application with `docker compose stop`. Next time, run `docker compose up -d --build` in the same repository. The `runtime-data` volume keeps the downloaded files between runs. **Using `docker compose down -v` removes that volume.** For a port conflict, an interrupted download, or a backend that stays unhealthy, see the [Docker guide](docs/DOCKER.md).

## Try a search

| Feature | What to try | What to expect |
| --- | --- | --- |
| Image search | Choose **Search by Image**, upload the [sample JPG](data/d1/sample_images/10180.jpg), and select **Discover Matches**. | Every product with cosine similarity strictly above 0.65, highest first, eight per page. Uploads support still JPEG, PNG, and WebP images up to 10 MiB and 25 megapixels. |
| Text search | Enter *white office shirt*, choose **Shirts** and **White**, then select **Discover**. | Products must match the filters and score above 0.28 in cosine similarity to the description. Results appear in descending score order, eight per page. |
| Filter-only browsing | Leave the description blank and choose a gender, category, or color. | Matching products appear in product ID order with a **Filter Match** label. |
| Related products | Under **You May Also Like**, use **Pair with** to select a search result. | For a shirt, the system looks for bottoms or footwear within compatible catalog gender labels. A product with no eligible matches returns an empty list. |

## How search works

FashionCLIP encodes a query image or description as a 512-dimensional vector. The backend compares it with normalized catalog **image** vectors using a FAISS `IndexFlatIP` index. Inner product on these normalized vectors gives cosine similarity. A higher score means the representations are closer. Related-product search reuses the selected item's stored vector and restricts candidates using the [complementary category rules](src/backend/related.py).

Docker Compose runs three services. The **setup** service downloads the catalog and index from the [runtime-v1 release](https://github.com/okok0814/IT_Project/releases/tag/runtime-v1) and the pinned FashionCLIP checkpoint from Hugging Face. It verifies the downloads against the [runtime manifest](deploy/runtime-manifest.json). The **backend** runs Flask under Gunicorn and warms both encoders before reporting readiness. The **frontend** serves the React build through Nginx and forwards API and product-image requests to Flask. [Compose configuration](compose.yaml) · [Retrieval code](src/backend/search.py)

The catalog comes from the [Fashion Product Images Dataset](https://www.kaggle.com/datasets/paramaggarwal/fashion-product-images-dataset). The serving model is [FashionCLIP](https://huggingface.co/patrickjohncyh/fashion-clip).

## Search API

Run this PowerShell example against the local Docker application. It requests the first three matches and prints their IDs, names, and scores.

```powershell
$body = '{"query":"white office shirt","category":"Shirts","color":"White","top_k":3,"offset":0}'
$result = Invoke-RestMethod -Method Post -Uri 'http://localhost:8080/api/v1/search/text' -ContentType 'application/json' -Body $body
$result.data | Select-Object product_id, name, similarity_score
```

| Method | Endpoint | Input or purpose |
| --- | --- | --- |
| POST | `/api/v1/search/image` | Multipart form with one `image` file and optional `top_k` |
| POST | `/api/v1/search/text` | JSON with a query, filters, or both. Supply `offset` for pagination and a top-level `total` in the response. |
| GET | `/api/v1/products/{product_id}/related` | Complementary products for an indexed item, with optional `top_k` |
| GET | `/dataset2/images/{filename}` | Catalog image referenced by a search result |
| GET | `/health` and `/ready` | Flask liveness and Docker backend readiness, respectively |

The [API reference](docs/API_docs.md) includes request fields, response examples, upload limits, and error codes.

## Development and verification

**Frontend development.** With Docker running on port 8080, you can edit the React UI and use Vite's live reload against the same backend. From the repository root, use Node.js 22.12 or later in the 22.x series and run the following in PowerShell.

```powershell
npm ci
$env:BACKEND_URL = 'http://127.0.0.1:8080'
npm run dev
```

Open the local URL printed by Vite, usually `http://localhost:5173`. Vite proxies API and catalog-image requests to `BACKEND_URL`. To build the frontend for deployment, run `npm run build`.

**Python development.** To run Flask directly, use Python 3.11 and Git. Install the project dependencies and download the serving model once.

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m scripts.download_search_model
```

Set `IMAGE_DIR` to the extracted catalog's `images` folder. The backend looks for `styles.csv` in its parent directory. By default it reads `embeddings/product_ids.npy` and `embeddings/index/fashionclip_image_embeddings_flat.index`. These files must match the catalog. If you need to generate them, run the following from the repository root with your extracted dataset path.

```powershell
$dataset = 'D:\datasets\fashion-dataset'
.\.venv\Scripts\python.exe -m scripts.embed_dataset2 --dataset-dir $dataset --output-dir embeddings
.\.venv\Scripts\python.exe -m scripts.faiss_index_and_latency --embeddings-dir embeddings
```

```powershell
$env:IMAGE_DIR = 'D:\datasets\fashion-dataset\images'
.\.venv\Scripts\python.exe -m src.backend.app
```

Flask listens on `http://127.0.0.1:5000`. To pair it with Vite, set `BACKEND_URL` to that address in the frontend terminal before running `npm run dev`.

**Verification.** Run `.\.venv\Scripts\python.exe -m pytest -q` for the automated suite. To exercise a running Docker installation with the real catalog and model, run `.\.venv\Scripts\python.exe -m scripts.verify_deployment --base-url http://localhost:8080 --with-ui` with Chrome installed. The verifier saves results and screenshots under `logs/`. [Recorded deployment checks](logs/20261117-172857Z-deployment/results.json) · [Volume reuse after restart](logs/20261117-173824Z-runtime-reuse/summary.json) · [API load-test results](logs/20261016-week42/verification/comparison.md)

## Public demo configuration

The browser loads the interface from [kaykaymydu.my](https://kaykaymydu.my) and sends search requests directly to the tunnel's HTTPS address. To bring the backend online, start Docker, wait for local readiness, then run the following on the Docker host.

```powershell
cloudflared tunnel --url http://127.0.0.1:8080
```

Set the Vercel Production variable `VITE_API_BASE_URL` to the HTTPS origin printed by `cloudflared`. The [frontend API client](src/api/fashionApi.js) appends the endpoint paths. Compose sets the backend's `ALLOWED_ORIGIN` to `https://kaykaymydu.my` so the browser can read the responses. Keep the host and tunnel running during the demo. When a new Quick Tunnel assigns a different address, update the variable and redeploy the frontend so Vite builds with the new value.
