'use client';

import { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Package,
  X,
  ZoomIn,
} from 'lucide-react';
import { useLanguage } from '@/providers/LanguageProvider';
import { cn } from '@/lib/cn';
import { SmartImage, resizedImageUrl } from '@/components/ui/SmartImage';

export type GalleryImage = {
  image_url: string;
  variant_name?: string;
  color_code?: string;
};

/**
 * Sent on `window` by the purchase panel when the buyer picks a variation
 * that has its own picture; `detail` is the picture's URL.
 */
export const VARIANT_IMAGE_EVENT = 'sathun:variant-image';

export function ProductGallery({
  images,
  productName,
}: {
  images: GalleryImage[];
  productName: string;
}) {
  const { t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [isZooming, setIsZooming] = useState(false);
  const [mousePos, setMousePos] = useState({ x: 50, y: 50 });
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  const active = images[index] ?? images[0] ?? null;

  // Show the picture of the variation the buyer picked in the purchase panel.
  useEffect(() => {
    const onPick = (event: Event) => {
      const url = (event as CustomEvent<string>).detail;
      const found = images.findIndex((img) => img.image_url === url);
      if (found !== -1) setIndex(found);
    };
    window.addEventListener(VARIANT_IMAGE_EVENT, onPick);
    return () => window.removeEventListener(VARIANT_IMAGE_EVENT, onPick);
  }, [images]);

  // Keyboard navigation for lightbox
  useEffect(() => {
    if (!lightboxOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
      if (e.key === 'ArrowLeft') prevImage();
      if (e.key === 'ArrowRight') nextImage();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxOpen, images.length]);

  const nextImage = () => {
    if (images.length <= 1) return;
    setIndex((prev) => (prev + 1) % images.length);
  };

  const prevImage = () => {
    if (images.length <= 1) return;
    setIndex((prev) => (prev - 1 + images.length) % images.length);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const { left, top, width, height } = containerRef.current.getBoundingClientRect();
    const x = ((e.clientX - left) / width) * 100;
    const y = ((e.clientY - top) / height) * 100;
    setMousePos({ x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) });
  };

  return (
    <div className="space-y-4">
      {/* 1. Main Showcase Hero Image */}
      <div
        ref={containerRef}
        onMouseEnter={() => setIsZooming(true)}
        onMouseLeave={() => setIsZooming(false)}
        onMouseMove={handleMouseMove}
        className="group relative aspect-square w-full cursor-crosshair overflow-hidden rounded-3xl border border-edge bg-surface shadow-subtle"
      >
        {active ? (
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={active.image_url}
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{
                opacity: 1,
                scale: isZooming ? 2.2 : 1,
                transformOrigin: `${mousePos.x}% ${mousePos.y}%`,
              }}
              exit={{ opacity: 0 }}
              transition={{ duration: isZooming ? 0.05 : 0.22, ease: 'easeOut' }}
              className="pointer-events-none absolute inset-0 select-none"
            >
              <SmartImage
                src={active.image_url}
                alt={productName}
                priority
                draggable={false}
                sizes="(min-width: 1280px) 640px, (min-width: 1024px) 50vw, 100vw"
                className="object-contain p-4"
              />
            </motion.div>
          </AnimatePresence>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 text-content-tertiary">
            <Package size={56} />
            <p className="text-lg">{t.noImage ?? 'No image'}</p>
          </div>
        )}

        {/* Hover Hint Badge */}
        {!isZooming && active && (
          <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1 text-2xs font-bold text-white backdrop-blur-md opacity-0 group-hover:opacity-100 transition-opacity">
            <ZoomIn size={12} />
            <span>Hover to zoom details</span>
          </div>
        )}

        {/* Fullscreen Expand Button */}
        {active && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxOpen(true);
            }}
            aria-label="Enlarge image"
            className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-xl bg-surface/90 border border-edge text-content-primary shadow-subtle backdrop-blur-md transition-all hover:bg-primary hover:text-white hover:scale-105 active:scale-95"
          >
            <Maximize2 size={16} />
          </button>
        )}

        {/* Left & Right Navigation Arrows */}
        {images.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                prevImage();
              }}
              aria-label="Previous image"
              className="absolute left-3 top-1/2 -translate-y-1/2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-surface/85 border border-edge text-content-primary shadow-card backdrop-blur-sm transition-all hover:bg-primary hover:text-white hover:scale-110 active:scale-95"
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                nextImage();
              }}
              aria-label="Next image"
              className="absolute right-3 top-1/2 -translate-y-1/2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-surface/85 border border-edge text-content-primary shadow-card backdrop-blur-sm transition-all hover:bg-primary hover:text-white hover:scale-110 active:scale-95"
            >
              <ChevronRight size={20} />
            </button>
          </>
        )}

        {/* Counter Badge */}
        {images.length > 1 && (
          <span className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-full bg-black/60 px-2.5 py-0.5 text-2xs font-extrabold text-white backdrop-blur-sm">
            {index + 1} / {images.length}
          </span>
        )}
      </div>

      {/* 2. Photo Thumbnails Strip */}
      {images.length > 1 && (
        <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-none">
          {images.map((img, idx) => (
            <motion.button
              key={`${img.image_url}-${idx}`}
              type="button"
              whileHover={{ y: -2 }}
              whileTap={{ scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 320, damping: 22 }}
              onClick={() => setIndex(idx)}
              aria-label={`Show image ${idx + 1} of ${images.length}`}
              aria-current={idx === index}
              className={cn(
                'relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border-2 bg-surface transition-all',
                idx === index
                  ? 'border-primary ring-2 ring-primary/20 shadow-sm'
                  : 'border-edge hover:border-edge-dark opacity-80 hover:opacity-100'
              )}
            >
              <SmartImage src={img.image_url} alt="" sizes="64px" className="object-contain p-1" />
            </motion.button>
          ))}
        </div>
      )}

      {/* 4. Fullscreen Lightbox Modal */}
      <AnimatePresence>
        {lightboxOpen && active && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-md">
            {/* Close Button */}
            <button
              onClick={() => setLightboxOpen(false)}
              className="absolute right-5 top-5 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
              aria-label="Close full view"
            >
              <X size={24} />
            </button>

            {/* Navigation Chevrons */}
            {images.length > 1 && (
              <>
                <button
                  onClick={prevImage}
                  className="absolute left-5 top-1/2 -translate-y-1/2 z-20 flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
                  aria-label="Previous"
                >
                  <ChevronLeft size={28} />
                </button>
                <button
                  onClick={nextImage}
                  className="absolute right-5 top-1/2 -translate-y-1/2 z-20 flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
                  aria-label="Next"
                >
                  <ChevronRight size={28} />
                </button>
              </>
            )}

            {/* Fullscreen Image */}
            <div className="relative max-h-[85vh] max-w-[85vw] overflow-hidden rounded-2xl">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resizedImageUrl(active.image_url, 1920)}
                alt={productName}
                className="max-h-[85vh] max-w-[85vw] object-contain"
              />
            </div>

            {/* Bottom Counter */}
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-4 py-1.5 text-sm font-bold text-white backdrop-blur-sm">
              {productName} ({index + 1} of {images.length})
            </div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
