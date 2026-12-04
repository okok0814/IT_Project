import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import ProductCard from '../components/ProductCard'
import { getRelatedProducts, searchByText, TEXT_RESULTS_PER_PAGE } from '../api/fashionApi'

const ITEMS_PER_PAGE = TEXT_RESULTS_PER_PAGE
const RECOMMENDATION_LIMIT = 8
const IMAGE_COSINE_CUTOFF = 0.65

function buildPageItems(currentPage, totalPages) {
  if (totalPages <= 10) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const maxVisibleNumbers = 9
  let start = Math.max(1, currentPage - 4)
  let end = Math.min(totalPages, start + maxVisibleNumbers - 1)

  if (end - start + 1 < maxVisibleNumbers) {
    start = Math.max(1, end - maxVisibleNumbers + 1)
  }

  const pages = []

  if (start > 1) {
    pages.push(1)

    if (start > 2) {
      pages.push('left-ellipsis')
    }
  }

  for (let page = start; page <= end; page += 1) {
    if (!pages.includes(page)) {
      pages.push(page)
    }
  }

  if (end < totalPages) {
    if (end < totalPages - 1) {
      pages.push('right-ellipsis')
    }

    pages.push(totalPages)
  }

  return pages
}

function buildMobilePageItems(currentPage, totalPages) {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const start = currentPage <= 3
    ? 1
    : Math.min(currentPage, totalPages - 3)
  const end = start + 3
  const pages = []

  for (let page = start; page <= end; page += 1) {
    pages.push(page)
  }

  if (end < totalPages) {
    if (end < totalPages - 1) {
      pages.push('right-ellipsis')
    }

    pages.push(totalPages)
  }

  return pages
}

export default function ResultsPage() {
  const location = useLocation()
  const navigate = useNavigate()

  const query = location.state?.query ?? ''
  const apiResults = location.state?.results
  const searchType = location.state?.searchType
  const uploadedImageName = location.state?.uploadedImageName
  const { gender, category, color } = location.state?.filters ?? {}

  const hasSearchResults = Array.isArray(apiResults)

  const isImageSearch = searchType === 'image'
  const isTextSearch = searchType === 'text'
  const isCatalogView = !hasSearchResults
  const [catalog, setCatalog] = useState(null)
  const [catalogFailed, setCatalogFailed] = useState(false)

  useEffect(() => {
    if (!isCatalogView || catalog) return
    let active = true
    setCatalogFailed(false)
    import('../data/textSearchDemoCatalog')
      .then(({ textSearchDemoCatalog }) => {
        if (active) setCatalog(textSearchDemoCatalog)
      })
      .catch(() => {
        if (active) setCatalogFailed(true)
      })
    return () => { active = false }
  }, [isCatalogView, catalog])

  const textTotal = location.state?.total
  const isPagedText = isTextSearch && hasSearchResults && Number.isSafeInteger(textTotal)
  const [pageSelection, setPageSelection] = useState(null)
  const [textPage, setTextPage] = useState(null)
  const [retryTextPage, setRetryTextPage] = useState(0)
  const currentPage = pageSelection?.key === location.key ? pageSelection.page : 1
  const pageOffset = (currentPage - 1) * ITEMS_PER_PAGE
  const needsTextPage = isPagedText && pageOffset > 0
  const pageResponse = textPage?.key === location.key && textPage.offset === pageOffset &&
    textPage.retry === retryTextPage ? textPage : null
  const pageLoading = needsTextPage && !pageResponse
  const pageError = needsTextPage ? pageResponse?.error : ''
  const products = needsTextPage
    ? pageResponse?.products ?? []
    : hasSearchResults ? apiResults : catalog ?? []
  const count = isPagedText ? textTotal : products.length
  const totalPages = Math.max(1, Math.ceil(count / ITEMS_PER_PAGE))

  useEffect(() => {
    if (!needsTextPage) return
    const controller = new AbortController()
    let active = true
    const timeout = setTimeout(() => controller.abort(), 120000)
    const page = { key: location.key, offset: pageOffset, retry: retryTextPage }
    searchByText(query, { gender, category, color }, ITEMS_PER_PAGE, {
      signal: controller.signal,
      offset: pageOffset,
    })
      .then(({ products }) => {
        if (active) setTextPage({ ...page, products })
      })
      .catch(error => {
        if (active) setTextPage({
          ...page,
          error: error.name === 'AbortError' ? 'Search timed out. Please try again.'
            : error instanceof TypeError ? 'Cannot reach the search server.' : error.message,
        })
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [needsTextPage, location.key, pageOffset, query, gender, category, color, retryTextPage])

  const paginatedProducts = useMemo(() => {
    if (isPagedText) return products
    return products.slice(pageOffset, pageOffset + ITEMS_PER_PAGE)
  }, [products, isPagedText, pageOffset])

  const pageItems = useMemo(
    () => buildPageItems(currentPage, totalPages),
    [currentPage, totalPages],
  )
  const mobilePageItems = useMemo(
    () => buildMobilePageItems(currentPage, totalPages),
    [currentPage, totalPages],
  )

  const [selectedProductId, setSelectedProductId] = useState('')
  const [retryRelated, setRetryRelated] = useState(0)
  const [related, setRelated] = useState({ sourceId: '', status: 'idle', products: [], error: '' })
  const sourceProductId = hasSearchResults && paginatedProducts.length
    ? (paginatedProducts.some(product => product.product_id === selectedProductId)
      ? selectedProductId : paginatedProducts[0].product_id)
    : ''

  useEffect(() => {
    if (!sourceProductId) return
    const controller = new AbortController()
    let active = true
    const timeout = setTimeout(() => controller.abort(), 120000)
    setRelated({ sourceId: sourceProductId, status: 'loading', products: [], error: '' })
    getRelatedProducts(sourceProductId, RECOMMENDATION_LIMIT, { signal: controller.signal })
      .then(products => {
        if (active) setRelated({ sourceId: sourceProductId, status: 'ready', products, error: '' })
      })
      .catch(error => {
        if (active) setRelated({ sourceId: sourceProductId, status: 'error', products: [],
          error: error.name === 'AbortError' ? 'Recommendations timed out. Please try again.'
            : error instanceof TypeError ? 'Cannot reach the recommendation server.' : error.message })
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [sourceProductId, retryRelated])

  const relatedStatus = related.sourceId === sourceProductId ? related.status : 'loading'
  const recommendationProducts = relatedStatus === 'ready' ? related.products : []

  const heading = isImageSearch
    ? 'IMAGE SEARCH RESULTS'
    : isTextSearch && query
      ? `Results for “${query}”`
      : isTextSearch
        ? 'TEXT SEARCH RESULTS'
        : 'FASHION PRODUCT IMAGES DATASET'

  const appliedFilters = [
    gender && { label: 'Gender', value: gender },
    category && { label: 'Category', value: category },
    color && { label: 'Color', value: color },
  ].filter(Boolean)

  const retryPath = isImageSearch ? '/search/image' : '/search/text'

  function goToPage(page) {
    const safePage = Math.min(Math.max(page, 1), totalPages)

    setPageSelection({ key: location.key, page: safePage })

    window.scrollTo({
      top: 0,
      behavior: 'smooth',
    })
  }

  if (isCatalogView && !catalog) {
    return catalogFailed ? (
      <div className="search-status search-status-error" role="alert">
        <span>Could not load the product catalog.</span>
        <button type="button" className="secondary-btn" onClick={() => window.location.reload()}>
          RELOAD CATALOG
        </button>
      </div>
    ) : <p role="status">Loading the product catalog...</p>
  }

  return (
    <div className="results-page">
      <section className="mini-hero">
        <div className="mini-hero-copy">
          <p className="eyebrow">
            {isImageSearch
              ? 'VISUAL MATCHES'
              : isTextSearch
                ? 'TEXT MATCHES'
                : ''}
          </p>

          <h1>{heading}</h1>

          {isImageSearch && uploadedImageName && (
            <p>
              Products with cosine similarity above {IMAGE_COSINE_CUTOFF} to <strong>{uploadedImageName}</strong>.
            </p>
          )}

          {isTextSearch && appliedFilters.length > 0 && (
            <div className="applied-filter-row" aria-label="Applied filters">
              <span className="applied-filter-label">APPLIED FILTERS</span>

              {appliedFilters.map((filter) => (
                <span className="applied-filter-chip" key={filter.label}>
                  {filter.label}: {filter.value}
                </span>
              ))}
            </div>
          )}
        </div>

      </section>

      {hasSearchResults && count === 0 ? (
        <section className="results-empty" role="status">
          <p className="eyebrow">NO MATCHES FOUND</p>

          <h2>No products matched the current search.</h2>

          <p>{isImageSearch ? 'Try another photo of the item.' : 'Try changing the query or selecting fewer filters.'}</p>

          <button
            type="button"
            className="primary-btn"
            onClick={() => navigate(retryPath)}
          >
            TRY ANOTHER SEARCH
          </button>
        </section>
      ) : (
        <>
          <section className="results-content">
            <div className="results-heading">
              <h2>
                {isCatalogView ? 'DATASET 2 PRODUCTS' : 'MATCHED PIECES'}{' '}
                <span>{count} {isCatalogView
                  ? (count === 1 ? 'CATALOG ITEM' : 'CATALOG ITEMS')
                  : (count === 1 ? 'RESULT' : 'RESULTS')}</span>
              </h2>

              <p>
                {isCatalogView ? (
                  <>
                    Source: <strong>Fashion Product Images Dataset</strong>
                  </>
                ) : (
                  <>
                    Sorted by:{' '}
                    <strong>
                      {isImageSearch
                        ? 'Cosine similarity'
                        : isTextSearch
                          ? (query ? 'Cosine similarity' : 'Product ID')
                          : 'Product ID'}
                    </strong>
                  </>
                )}
              </p>
            </div>

            {pageLoading && <p role="status">Loading products...</p>}
            {pageError && (
              <div role="alert" className="search-status search-status-error">
                <span>{pageError}</span>
                <button type="button" className="secondary-btn" onClick={() => setRetryTextPage(value => value + 1)}>
                  RETRY PAGE
                </button>
              </div>
            )}
            <div className="product-grid">
              {paginatedProducts.map((product, index) => (
                <ProductCard
                  key={product.product_id ?? product.id ?? `${currentPage}-${index}`}
                  product={product}
                  cosineCutoff={isImageSearch ? IMAGE_COSINE_CUTOFF : undefined}
                />
              ))}
            </div>
          </section>

          {count > ITEMS_PER_PAGE && (
            <nav className="pagination-wrap" aria-label="Results pagination">
              <div className="pagination-summary">
                Page {currentPage} of {totalPages}
              </div>

              <div className="pagination pagination-desktop">
                <button
                  type="button"
                  className="pagination-btn pagination-arrow"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 1}
                  aria-label="Previous page"
                >
                  &lt;
                </button>

                {pageItems.map((item, index) => {
                  if (typeof item === 'string') {
                    return (
                      <span
                        className="pagination-ellipsis"
                        key={`${item}-${index}`}
                        aria-hidden="true"
                      >
                        …
                      </span>
                    )
                  }

                  return (
                    <button
                      type="button"
                      className={`pagination-btn ${currentPage === item ? 'pagination-active' : ''}`}
                      onClick={() => goToPage(item)}
                      aria-current={currentPage === item ? 'page' : undefined}
                      key={item}
                    >
                      {item}
                    </button>
                  )
                })}

                <button
                  type="button"
                  className="pagination-btn pagination-arrow"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage === totalPages}
                  aria-label="Next page"
                >
                  &gt;
                </button>
              </div>

              <div className="pagination pagination-mobile">
                <button
                  type="button"
                  className="pagination-btn pagination-arrow"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 1}
                  aria-label="Previous page"
                >
                  &lt;
                </button>

                {mobilePageItems.map((item, index) => {
                  if (typeof item === 'string') {
                    return (
                      <span
                        className="pagination-ellipsis"
                        key={`${item}-${index}`}
                        aria-hidden="true"
                      >
                        …
                      </span>
                    )
                  }

                  return (
                    <button
                      type="button"
                      className={`pagination-btn ${currentPage === item ? 'pagination-active' : ''}`}
                      onClick={() => goToPage(item)}
                      aria-current={currentPage === item ? 'page' : undefined}
                      key={item}
                    >
                      {item}
                    </button>
                  )
                })}

                <button
                  type="button"
                  className="pagination-btn pagination-arrow"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage === totalPages}
                  aria-label="Next page"
                >
                  &gt;
                </button>
              </div>
              <form
                className="pagination-jump"
                key={location.key + '-' + currentPage}
                onSubmit={(event) => {
                  event.preventDefault()
                  goToPage(event.currentTarget.elements.pageNumber.valueAsNumber)
                }}
              >
                <label htmlFor="page-number">Go to page</label>
                <input
                  id="page-number"
                  name="pageNumber"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={totalPages}
                  step={1}
                  required
                  placeholder={`1–${totalPages}`}
                />
                <button type="submit" className="pagination-btn">Go</button>
              </form>
            </nav>
          )}
        </>
      )}

      {sourceProductId && (
        <section className="related-section" aria-labelledby="related-title">
          <div className="related-heading">
            <div>
              <h2 id="related-title">YOU MAY ALSO LIKE</h2>
              <p className="related-description">Explore pieces from complementary categories to pair with your chosen item.</p>
            </div>

            <span className="related-count">
              {relatedStatus === 'loading' ? 'LOADING...' : `${recommendationProducts.length} SUGGESTIONS`}
            </span>
          </div>

          <div className="related-source-control">
            <label htmlFor="related-source">Pair with</label>
            <select id="related-source" value={sourceProductId}
              onChange={event => setSelectedProductId(event.target.value)}>
              {paginatedProducts.map(product => (
                <option key={product.product_id} value={product.product_id}>
                  {product.name || `Product ${product.product_id}`} ({product.product_id})
                </option>
              ))}
            </select>
          </div>
          {relatedStatus === 'loading' && <p role="status">Finding complementary products...</p>}
          {relatedStatus === 'error' && (
            <div role="alert" className="search-status search-status-error">
              <span>{related.error}</span>
              <button type="button" className="secondary-btn" onClick={() => setRetryRelated(value => value + 1)}>RETRY RECOMMENDATIONS</button>
            </div>
          )}
          {relatedStatus === 'ready' && !recommendationProducts.length && (
            <p role="status">No complementary products are available for this item yet. Try another item.</p>
          )}
          <div className="related-products-grid">
            {recommendationProducts.map((product) => (
              <ProductCard
                key={`related-${product.product_id}`}
                product={product}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
