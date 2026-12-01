import {
  AudioLines,
  Captions,
  Film,
  Image as ImageIcon,
  Waves,
  type LucideIcon,
} from 'lucide-react';
import type { MediaCategory } from '../core/media/types';

export interface CategoryMeta {
  label: string;
  plural: string;
  icon: LucideIcon;
  /** Tailwind classes using the category's track colour. */
  lane: string;
  text: string;
  dot: string;
}

export const CATEGORY_META: Record<MediaCategory, CategoryMeta> = {
  video: {
    label: 'Video',
    plural: 'Video',
    icon: Film,
    lane: 'bg-video',
    text: 'text-video',
    dot: 'bg-video',
  },
  audio: {
    label: 'Audio',
    plural: 'Audio',
    icon: AudioLines,
    lane: 'bg-audio',
    text: 'text-audio',
    dot: 'bg-audio',
  },
  image: {
    label: 'Image',
    plural: 'Images',
    icon: ImageIcon,
    lane: 'bg-image',
    text: 'text-image',
    dot: 'bg-image',
  },
  subtitle: {
    label: 'Subtitles',
    plural: 'Subtitles',
    icon: Captions,
    lane: 'bg-subtitle',
    text: 'text-subtitle',
    dot: 'bg-subtitle',
  },
  stream: {
    label: 'Stream',
    plural: 'Streams',
    icon: Waves,
    lane: 'bg-stream',
    text: 'text-stream',
    dot: 'bg-stream',
  },
};
