-- Allow profile owners to use short videos as profile covers.
-- The existing facehub-avatars bucket remains public-read and owner-write only.
update storage.buckets
set allowed_mime_types = array[
  'image/jpeg','image/png','image/webp','image/avif',
  'video/mp4','video/webm','video/quicktime'
],
file_size_limit = 104857600
where id = 'facehub-avatars';
