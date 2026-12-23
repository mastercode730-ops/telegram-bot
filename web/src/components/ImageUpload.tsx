import { ClipboardPaste, ImagePlus, LoaderCircle, Upload, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiUrl } from '../lib/api';
import { useToast } from './toast';
import { Button, cx } from './ui';

/** Converts any browser-decodable image (e.g. WebP/BMP/clipboard screenshot) into a PNG File when not already JPG/PNG. */
async function normalizeImageFile(blob: Blob, fallbackName = 'pasted-image.png'): Promise<File> {
  if (blob.type === 'image/jpeg' || blob.type === 'image/png') {
    const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
    const name = blob instanceof File && blob.name ? blob.name : `pasted-image.${ext}`;
    return blob instanceof File ? blob : new File([blob], name, { type: blob.type });
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the pasted image format'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Browser canvas unavailable');
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to convert image to PNG'))), 'image/png');
    });
    return new File([pngBlob], fallbackName, { type: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ImageUpload({
  imageId,
  onChange,
  alt = 'Attached image',
}: {
  imageId: number | null;
  onChange: (id: number | null) => void;
  alt?: string;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const upload = useCallback(
    async (raw?: Blob | File | null, fromPaste = false) => {
      if (!raw) return;
      if (raw.type && !raw.type.startsWith('image/')) {
        return toast.error('Only image files (JPG, PNG, or pasted screenshots) are supported');
      }
      setBusy(true);
      try {
        const file = await normalizeImageFile(raw);
        if (file.size > 5 * 1024 * 1024) {
          toast.error('The image must be 5 MB or smaller');
          return;
        }
        const body = new FormData();
        body.append('file', file);
        const res = await api<{ id: number }>('/images', { method: 'POST', body });
        onChange(res.id);
        if (fromPaste) toast.success('Image pasted!');
      } catch (err) {
        toast.error(err);
      } finally {
        setBusy(false);
      }
    },
    [onChange, toast],
  );

  // WhatsApp-style global Ctrl+V / Cmd+V image paste anywhere on the page while this uploader is visible.
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      let imageFile: File | null = null;
      for (const item of Array.from(dt.items ?? [])) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          imageFile = item.getAsFile();
          if (imageFile) break;
        }
      }
      if (!imageFile && dt.files?.length) {
        for (const f of Array.from(dt.files)) {
          if (f.type.startsWith('image/')) {
            imageFile = f;
            break;
          }
        }
      }
      if (!imageFile) return;
      e.preventDefault();
      void upload(imageFile, true);
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [upload]);

  async function pasteFromClipboardButton() {
    if (!navigator.clipboard?.read) {
      toast.error('Press Ctrl+V on your keyboard to paste an image');
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          await upload(blob, true);
          return;
        }
      }
      toast.error('No image found in clipboard. Copy an image or screenshot first, then paste.');
    } catch {
      toast.error('Press Ctrl+V on your keyboard to paste the copied image');
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => {
          void upload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {imageId ? (
        <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="relative overflow-hidden rounded-xl border border-line">
          <img src={apiUrl(`/images/${imageId}`)} alt={alt} className="max-h-56 w-full object-cover" />
          <div className="absolute top-2.5 right-2.5 flex flex-wrap gap-1.5">
            <Button variant="secondary" size="sm" icon={ClipboardPaste} loading={busy} onClick={() => void pasteFromClipboardButton()}>
              Paste new
            </Button>
            <Button variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}>
              Replace
            </Button>
            <Button variant="danger" size="sm" icon={X} aria-label="Remove image" onClick={() => onChange(null)}>
              Remove
            </Button>
          </div>
        </motion.div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void upload(e.dataTransfer.files[0]);
          }}
          className={cx(
            'flex w-full flex-col items-center gap-2.5 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all',
            over ? 'scale-[1.01] border-accent bg-accent-soft' : 'border-line hover:border-accent/70 hover:bg-subtle/40',
          )}
        >
          {busy ? <LoaderCircle className="size-6 animate-spin text-accent" /> : <ImagePlus className="size-6 text-accent" />}
          <div>
            <p className="text-sm font-medium">{busy ? 'Uploading image…' : 'Paste (Ctrl+V), drop an image here, or choose a file'}</p>
            <p className="mt-0.5 text-xs text-muted">Copy any image or screenshot from WhatsApp, Chrome, or PC and press Ctrl+V · up to 5 MB</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
            <Button type="button" size="sm" icon={ClipboardPaste} loading={busy} onClick={() => void pasteFromClipboardButton()}>
              Paste image
            </Button>
            <Button type="button" variant="secondary" size="sm" icon={Upload} disabled={busy} onClick={() => input.current?.click()}>
              Choose file
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
