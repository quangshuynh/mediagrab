/**
 * Size limits shared by the content script and the service worker. Kept in a
 * dependency-free module so the content script bundle stays small.
 */
export const MAX_REPORT_ITEMS = 400;
export const MAX_URL_LENGTH = 8192;
export const MAX_DATA_URL_LENGTH = 2_000_000;
/** Images up to this width and height show nothing: pages use them to count visits. */
export const MAX_PIXEL_SIZE = 2;
