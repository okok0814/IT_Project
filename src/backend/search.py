"""FashionCLIP image embeddings and the existing normalized, flat FAISS index."""
from pathlib import Path
from threading import Lock
from urllib.parse import quote

import numpy as np

from .metadata import ProductMetadata
from .related import COMPLEMENTARY_CATEGORIES, COMPATIBLE_GENDERS


# Raw cosine cutoff for text queries against the runtime-v1 FashionCLIP image index.
TEXT_COSINE_CUTOFF = 0.28
IMAGE_COSINE_CUTOFF = 0.65


class ProductNotFoundError(LookupError):
    pass


class FashionSearch:
    def __init__(self, config):
        import faiss
        import torch
        from transformers import CLIPModel, CLIPProcessor

        self.image_dir = Path(config["IMAGE_DIR"])
        if not self.image_dir.is_dir():
            raise FileNotFoundError(f"Set IMAGE_DIR to the catalog image folder: {self.image_dir}")
        self.index = faiss.read_index(str(config["INDEX_PATH"]))
        # Existing embedding script saved an object array; only load trusted local artifacts.
        self.ids = np.load(config["PRODUCT_IDS_PATH"], allow_pickle=True).astype(str)
        if self.ids.ndim != 1 or self.index.ntotal != len(self.ids) or not len(self.ids):
            raise ValueError("FAISS index and product IDs must have equal, nonzero row counts")
        if not isinstance(self.index, faiss.IndexFlatIP) or self.index.d != 512:
            raise ValueError("Expected a 512-dimensional FashionCLIP IndexFlatIP")
        norms = np.linalg.norm(self.index.reconstruct_n(0, self.index.ntotal), axis=1)
        if not np.allclose(norms, 1, atol=1e-3):
            raise ValueError("Catalog vectors must be L2 normalized for cosine similarity")
        if len(set(self.ids)) != len(self.ids):
            raise ValueError("Duplicate product IDs")
        if any(not (self.image_dir / f"{pid}.jpg").is_file() for pid in self.ids):
            raise FileNotFoundError("IMAGE_DIR must contain a JPG for every indexed product ID")
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        kwargs = {"cache_dir": config["MODEL_CACHE"], "local_files_only": True}
        self.processor = CLIPProcessor.from_pretrained(config["MODEL_PATH"], use_fast=False, **kwargs)
        self.model = CLIPModel.from_pretrained(config["MODEL_PATH"], **kwargs).to(self.device).eval()
        self.lock = Lock()
        self.metadata_path = config.get("METADATA_PATH") or str(self.image_dir.parent / "styles.csv")
        self.metadata = None
        self.metadata_lock = Lock()

    def _embed_image(self, image):
        import torch

        with self.lock, torch.inference_mode():
            inputs = self.processor(images=image, return_tensors="pt").to(self.device)
            return self.model.get_image_features(**inputs).float().cpu().numpy()

    def search(self, image, top_k=None):
        vector = self._embed_image(image)
        if top_k is not None:
            return self._search_vector(vector, top_k)
        positions, scores = self._ranked_matches(vector, IMAGE_COSINE_CUTOFF)
        return [self._result(pos, score) for pos, score in zip(positions, scores)]

    def _embed_text(self, query):
        import torch

        with self.lock, torch.inference_mode():
            inputs = self.processor(text=[query], return_tensors="pt", padding=True,
                                    truncation=True, max_length=self.model.config.text_config.max_position_embeddings).to(self.device)
            return self.model.get_text_features(**inputs).float().cpu().numpy()

    def _ensure_metadata(self):
        # Lazy metadata loading keeps existing image search independent of the CSV.
        with self.metadata_lock:
            if self.metadata is None:
                self.metadata = ProductMetadata(self.metadata_path, self.ids)

    def search_text(self, query, top_k, filters):
        results, _ = self.search_text_page(query, top_k, filters)
        return results

    def search_text_page(self, query, top_k, filters, offset=None):
        self._ensure_metadata()
        mask = self.metadata.mask(filters)
        start = offset or 0
        if not mask.any():
            return [], 0
        if not query:
            # Filter-only browsing has deterministic ID ordering and no embedding score.
            order = self.metadata.id_order
            positions = order[mask[order]][start:start + top_k]
            return [self._result(pos, None, include_metadata=True) for pos in positions], int(mask.sum())

        positions, scores = self._ranked_matches(self._embed_text(query), TEXT_COSINE_CUTOFF, mask)
        page = slice(start, start + top_k)
        return [self._result(pos, score, include_metadata=True)
                for pos, score in zip(positions[page], scores[page])], len(positions)

    def _ranked_matches(self, vector, cutoff, mask=None):
        # IndexFlatIP range search uses a strict lower bound on normalized inner products.
        _, scores, positions = self.index.range_search(self._unit_query(vector), cutoff)
        if mask is not None:
            keep = mask[positions]
            scores, positions = scores[keep], positions[keep]
        order = np.lexsort((positions, -scores))
        return positions[order], scores[order]

    def related_products(self, product_id, top_k):
        positions = np.flatnonzero(self.ids == product_id)
        if not len(positions):
            raise ProductNotFoundError(product_id)
        self._ensure_metadata()
        position = int(positions[0])
        categories = COMPLEMENTARY_CATEGORIES.get(self.metadata.values["category"][position], frozenset())
        genders = COMPATIBLE_GENDERS.get(self.metadata.values["gender"][position], frozenset())
        if not categories or not genders:
            return []
        mask = self.metadata.any_of("category", categories)
        mask &= self.metadata.any_of("gender", genders)
        mask[position] = False
        if not mask.any():
            return []
        # The catalog product already has an embedding: no image/text inference.
        vector = self.index.reconstruct(position).reshape(1, -1)
        results = self._search_vector(vector, top_k, mask)
        for result in results:
            result["match_type"] = "complementary"
            result["source_product_id"] = product_id
        return results

    def _result(self, position, score, include_metadata=False):
        product_id = str(self.ids[position])
        cosine = None if score is None else max(-1.0, min(1.0, float(score)))
        result = {"product_id": product_id,
                  "image_url": f"/dataset2/images/{quote(product_id, safe='')}.jpg",
                  "similarity_score": cosine}
        if include_metadata:
            if cosine is not None:
                result["similarity_score"] = round(cosine, 6)
            result.update(self.metadata.rows[position])
            result["name"] = result["name"] or f"Product {self.ids[position]}"
            result["match_type"] = "metadata" if score is None else "semantic"
        return result

    def _unit_query(self, vector):
        vector = np.ascontiguousarray(vector, dtype=np.float32)
        norm = np.linalg.norm(vector)
        if vector.shape != (1, self.index.d) or not np.isfinite(vector).all() or norm <= 0:
            raise ValueError("Invalid query embedding")
        return vector / norm

    def _search_vector(self, vector, top_k, mask=None):
        import faiss

        vector = self._unit_query(vector)
        # The selector belongs to this call; concurrent filters cannot interfere.
        params = None
        candidate_k = min(top_k, self.index.ntotal)
        if mask is not None and not mask.all():
            eligible = np.flatnonzero(mask).astype(np.int64)
            if not len(eligible):
                return []
            selector = faiss.IDSelectorArray(eligible)
            params = faiss.SearchParameters(sel=selector)
            candidate_k = min(top_k, len(eligible))
        scores, positions = self.index.search(vector, candidate_k, params=params)
        results = []
        for score, pos in zip(scores[0], positions[0]):
            if pos >= 0 and (mask is None or mask[pos]):
                results.append(self._result(pos, score, include_metadata=mask is not None))
        return results
