#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
command -v curl >/dev/null
command -v jq >/dev/null
command -v psql >/dev/null

# Supabase CLI exports API_URL, ANON_KEY, and SERVICE_ROLE_KEY for the local stack.
eval "$(supabase status -o env)"
: "${API_URL:?Missing API_URL from supabase status}"
: "${ANON_KEY:?Missing ANON_KEY from supabase status}"
: "${SERVICE_ROLE_KEY:?Missing SERVICE_ROLE_KEY from supabase status}"

password='FaceHUB-local-storage-test-Only-123!'
sender_email="storage-sender-$(date +%s)-$RANDOM@example.invalid"
recipient_email="storage-recipient-$(date +%s)-$RANDOM@example.invalid"
outsider_email="storage-outsider-$(date +%s)-$RANDOM@example.invalid"
conversation_id="$(cat /proc/sys/kernel/random/uuid)"
tmp_dir="$(mktemp -d)"
tmp_file="$tmp_dir/photo.jpg"
upload_response="$tmp_dir/upload-response"
api_response="$tmp_dir/api-response"
sender_id=''
recipient_id=''
outsider_id=''

cleanup() {
  for id in "$sender_id" "$recipient_id" "$outsider_id"; do
    if [[ -n "$id" ]]; then
      curl --silent --show-error -X DELETE "$API_URL/auth/v1/admin/users/$id" \
        -H "apikey: $SERVICE_ROLE_KEY" \
        -H "Authorization: Bearer $SERVICE_ROLE_KEY" >/dev/null || true
    fi
  done
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

# A real 1x1 JPEG, so the test exercises the declared media type honestly.
printf '%s' '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/AI//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AE//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AE//2Q==' | base64 -d > "$tmp_file"

admin_create_user() {
  curl --fail-with-body --silent --show-error \
    -X POST "$API_URL/auth/v1/admin/users" \
    -H "apikey: $SERVICE_ROLE_KEY" \
    -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
    -H 'Content-Type: application/json' \
    -d "$(jq -n --arg email "$1" --arg password "$password" '{email:$email,password:$password,email_confirm:true}')" 
}

sender_json="$(admin_create_user "$sender_email")"
recipient_json="$(admin_create_user "$recipient_email")"
outsider_json="$(admin_create_user "$outsider_email")"
sender_id="$(jq -r '.id' <<<"$sender_json")"
recipient_id="$(jq -r '.id' <<<"$recipient_json")"
outsider_id="$(jq -r '.id' <<<"$outsider_json")"
for id in "$sender_id" "$recipient_id" "$outsider_id"; do
  [[ "$id" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "Auth Admin did not return a user UUID" >&2; exit 1; }
done

login() {
  curl --fail-with-body --silent --show-error \
    -X POST "$API_URL/auth/v1/token?grant_type=password" \
    -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' \
    -d "$(jq -n --arg email "$1" --arg password "$password" '{email:$email,password:$password}')" \
    | jq -er '.access_token'
}
sender_token="$(login "$sender_email")"
recipient_token="$(login "$recipient_email")"
outsider_token="$(login "$outsider_email")"

media_path="$sender_id/messages/$conversation_id/http-api-photo.jpg"
storage_url="$API_URL/storage/v1/object/facehub-media/$media_path"

# Upload actual bytes through the Storage HTTP API as the sender.
upload_code="$(curl --silent --show-error -o "$upload_response" -w '%{http_code}' \
  -X POST "$storage_url" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $sender_token" \
  -H 'Content-Type: image/jpeg' -H 'x-upsert: false' --data-binary "@$tmp_file")"
[[ "$upload_code" =~ ^2 ]] || { cat "$upload_response" >&2; echo "Sender upload failed: HTTP $upload_code" >&2; exit 1; }

# Seed the real message reference so conversation membership, not folder ownership,
# is what grants the recipient access to this attachment.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -v sender_id="$sender_id" -v recipient_id="$recipient_id" \
  -v conversation_id="$conversation_id" -v media_path="$media_path" <<'SQL'
insert into public.conversations (id, kind, created_by)
values (:'conversation_id'::uuid, 'direct', :'sender_id'::uuid);
insert into public.conversation_members (conversation_id, user_id, role)
values
  (:'conversation_id'::uuid, :'sender_id'::uuid, 'owner'),
  (:'conversation_id'::uuid, :'recipient_id'::uuid, 'member');
insert into public.messages (conversation_id, sender_id, body, media_path, media_type)
values (:'conversation_id'::uuid, :'sender_id'::uuid, '', :'media_path', 'image');
SQL

http_status() {
  curl --silent --show-error -o "$api_response" -w '%{http_code}' "$@"
}

# Conversation recipient must be able to download the attached media.
recipient_get="$(http_status "$storage_url" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $recipient_token")"
[[ "$recipient_get" =~ ^2 ]] || { echo "Conversation recipient download failed: HTTP $recipient_get" >&2; exit 1; }
cmp -s "$tmp_file" "$api_response" || { echo "Recipient download bytes differ from uploaded file" >&2; exit 1; }

# Outsider cannot download the same object.
outsider_get="$(http_status "$storage_url" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $outsider_token")"
[[ "$outsider_get" =~ ^4[0-9][0-9]$ ]] || { echo "Expected an authorization/client denial for outsider download, got HTTP $outsider_get" >&2; cat "$api_response" >&2; exit 1; }

# Recipient is not the owner of the sender's UID folder and cannot delete it.
recipient_delete="$(http_status -X DELETE "$storage_url" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $recipient_token")"
[[ "$recipient_delete" =~ ^4[0-9][0-9]$ ]] || { echo "Expected an authorization/client denial for recipient delete, got HTTP $recipient_delete" >&2; cat "$api_response" >&2; exit 1; }

# Sender owns the UID folder and can delete their uploaded object.
sender_delete="$(http_status -X DELETE "$storage_url" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $sender_token")"
[[ "$sender_delete" =~ ^2 ]] || { echo "Sender could not delete own media: HTTP $sender_delete" >&2; exit 1; }

echo "PASS: sender upload, recipient download, outsider denial, recipient delete denial, sender delete."
