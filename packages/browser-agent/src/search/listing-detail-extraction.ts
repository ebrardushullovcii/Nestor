/** What other packages use to read one listing's page. */
export {
  stripPictographGlyphs,
  normalizeListingText,
} from "./html/html-entities";

export { htmlToPlainText } from "./html/html-to-text";
export { extractListingDetailFromHtml } from "./html/job-posting";
export { publishedWorkFacts } from "./html/job-posting-facts";
export { listingPageLinks, listingPageText } from "./html/listing-page-text";
