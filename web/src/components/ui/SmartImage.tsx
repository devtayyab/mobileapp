'use client';

/**
 * The one way to render a photo on the site.
 *
 * Product and category photos are stored at whatever size the supplier
 * uploaded (2 MB PNGs, 14 MB originals from Pexels). Rendering those URLs in a
 * plain <img> made a product tile download megabytes to fill 250 pixels. This
 * component asks for an image no larger than the slot it is drawn in:
 *
 *   - Pexels URLs    -> Pexels' own resizer (`?auto=compress&w=`), no proxy
 *   - Supabase/local -> the Next.js image optimizer (resized WebP, cached)
 *   - anything else  -> plain <img> (a host the optimizer is not allowed to
 *                       fetch would otherwise throw)
 *
 * If the optimized request fails for any reason, it falls back to the original
 * URL, so a photo is never lost to the optimizer.
 */

import { useState } from 'react';
import Image, { type ImageLoaderProps } from 'next/image';
import { cn } from '@/lib/cn';

type Kind = 'pexels' | 'optimizer' | 'plain';

function kindOf(src: string): Kind {
  if (src.startsWith('/') && !src.startsWith('//')) return 'optimizer';
  try {
    const { protocol, hostname } = new URL(src);
    if (protocol !== 'https:') return 'plain';
    if (hostname === 'images.pexels.com') return 'pexels';
    // Must stay in step with `images.remotePatterns` in next.config.js.
    if (hostname.endsWith('.supabase.co')) return 'optimizer';
  } catch {
    // not a URL we understand (blob:, data:, malformed) — render it as-is
  }
  return 'plain';
}

function pexelsLoader({ src, width, quality }: ImageLoaderProps) {
  const url = new URL(src);
  url.search = '';
  return `${url.toString()}?auto=compress&cs=tinysrgb&w=${width}&q=${quality ?? 75}`;
}

/** Widths the optimizer accepts — `deviceSizes` + `imageSizes` in next.config.js. */
const OPTIMIZER_WIDTHS = [64, 128, 256, 384, 640, 828, 1280, 1920];

/**
 * A resized URL for places that need a plain <img> (the lightbox, which sizes
 * itself from the image's own dimensions).
 */
export function resizedImageUrl(src: string, width: number): string {
  const kind = kindOf(src);
  if (kind === 'pexels') return pexelsLoader({ src, width });
  if (kind === 'optimizer') {
    const w = OPTIMIZER_WIDTHS.find((size) => size >= width) ?? 1920;
    return `/_next/image?url=${encodeURIComponent(src)}&w=${w}&q=75`;
  }
  return src;
}

type SmartImageProps = {
  src: string;
  alt: string;
  /**
   * How wide the image is drawn, as a CSS `sizes` value — e.g. `"64px"` or
   * `"(min-width: 1024px) 20vw, 50vw"`. This is what keeps the download small.
   */
  sizes: string;
  className?: string;
  /** Above-the-fold image: load immediately instead of lazily. */
  priority?: boolean;
  /**
   * Omit to fill the nearest positioned ancestor (it must be `relative`).
   * Pass both for an image with a fixed box.
   */
  width?: number;
  height?: number;
  draggable?: boolean;
};

export function SmartImage({
  src,
  alt,
  sizes,
  className,
  priority = false,
  width,
  height,
  draggable,
}: SmartImageProps) {
  const [failed, setFailed] = useState(false);
  const kind = failed ? 'plain' : kindOf(src);
  const fill = width == null || height == null;

  if (kind === 'plain') {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={alt}
        width={fill ? undefined : width}
        height={fill ? undefined : height}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        draggable={draggable}
        className={cn(fill && 'absolute inset-0 h-full w-full', className)}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      sizes={sizes}
      priority={priority}
      draggable={draggable}
      loader={kind === 'pexels' ? pexelsLoader : undefined}
      onError={() => setFailed(true)}
      className={className}
      {...(fill ? { fill: true } : { width, height })}
    />
  );
}
