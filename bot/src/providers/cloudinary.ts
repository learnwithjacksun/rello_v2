import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env.js';

cloudinary.config({
  cloud_name: env.CLOUDINARY_CLOUD_NAME,
  api_key: env.CLOUDINARY_API_KEY,
  api_secret: env.CLOUDINARY_API_SECRET,
  secure: true,
});

/** Upload straight from the remote URL; Cloudinary fetches it server-side. */
export async function uploadVideoFromUrl(url: string, userId: string) {
  const r = await cloudinary.uploader.upload(url, {
    resource_type: 'video',
    folder: `rello/${userId}`,
    chunk_size: 20_000_000,
  });
  return {
    url: r.secure_url as string,
    publicId: r.public_id as string,
    bytes: r.bytes as number,
    duration: r.duration as number | undefined,
    thumb: r.secure_url.replace(/\.\w+$/, '.jpg') as string,
  };
}

export async function uploadVideoBuffer(buf: Buffer, userId: string) {
  return new Promise<Awaited<ReturnType<typeof uploadVideoFromUrl>>>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ resource_type: 'video', folder: `rello/${userId}` }, (err, r) => {
        if (err || !r) return reject(err ?? new Error('upload failed'));
        resolve({
          url: r.secure_url, publicId: r.public_id, bytes: r.bytes, duration: r.duration,
          thumb: r.secure_url.replace(/\.\w+$/, '.jpg'),
        });
      })
      .end(buf);
  });
}

export async function deleteVideo(publicId: string) {
  await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
}
