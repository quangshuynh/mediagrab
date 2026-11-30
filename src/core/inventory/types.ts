import type { MediaCategory } from '../media/types';

/** A downloaded media item with attribution details, kept for creator workflows. */
export interface InventoryItem {
  id: string;
  downloadedAt: number;
  title: string;
  /** Redacted media URL (credentials and signatures removed). */
  mediaUrl: string;
  /** Redacted source page URL. */
  sourcePageUrl: string | null;
  website: string | null;
  siteName: string | null;
  /** Only filled from metadata the page states explicitly, or by the user. */
  creator: string | null;
  license: string | null;
  licenseUrl: string | null;
  localFilename: string;
  category: MediaCategory;
  mime: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  size: number | null;
  tags: string[];
  project: string | null;
  notes: string;
}
