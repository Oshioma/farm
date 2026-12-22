import { supabase } from "@/lib/supabase";

/* The public bucket crop and plant photos already use. */
const PHOTO_BUCKET = "plant-images";
const MAX_SIDE = 1600;

export class PhotoError extends Error {}

/* Phone photos are shrunk to a JPEG of at most 1600px a side, so they upload
   and open quickly on a farm connection. */
async function shrinkPhoto(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    /* A file this browser can't draw (e.g. HEIC) wouldn't show in the SOP either. */
    throw new PhotoError("That file can't be opened as a photo. Try a JPG or PNG.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoError("Photo didn't upload. Please try again.");
  /* JPEG has no transparency; without this, see-through areas turn black. */
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new PhotoError("Photo didn't upload. Please try again.");
  return blob;
}

/** Uploads a photo for a farm's SOP or crop guide and returns its public address. */
export async function uploadSopPhoto(farmId: string, file: File): Promise<string> {
  const blob = await shrinkPhoto(file);
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const path = `${farmId}/sops/${name}.jpg`;
  const { error } = await supabase.storage
    .from(PHOTO_BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  if (error) throw error;
  return supabase.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;
}
