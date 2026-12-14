// Pure wiki logic ported from the llm_wiki v0.6.13 Rust commands. No I/O:
// callers load the files under the project's wiki/ folder and pass them in.

export type { WikiFile } from "./rust"
export { byteCompare, walkOrderCompare } from "./rust"

export {
  buildSnippet,
  buildVectorSnippet,
  extractImageRefs,
  extractTitle,
  graphResultQuota,
  MAX_SEARCH_FILES,
  rankVectorPages,
  resolveTopK,
  searchMode,
  searchPages,
  tokenizeQuery,
  vectorPageId,
} from "./search"
export type {
  ChunkHit,
  PageVectorResult,
  ProjectSearchResponse,
  ProjectSearchResult,
  SearchImageRef,
  SearchOptions,
} from "./search"

export { extractGraphLinks, parseLinks } from "./wikilinks"
export { pageLinks } from "./page-links"
export type { PageLinkEntry, PageLinksResponse } from "./page-links"

export { findRelatedPages } from "./related"

export {
  missingPageBody,
  missingPageDefaultBody,
  nextFreeStem,
  safeMissingPageStem,
  validateMissingPageContent,
  validateMissingPageTitle,
} from "./missing-page"

export { frontmatterValue, rebuildWikiIndex } from "./index-rebuild"
export type { RebuildIndexResult } from "./index-rebuild"

export { orgToMarkdown } from "./org"
