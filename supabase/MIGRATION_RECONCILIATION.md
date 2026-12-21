# Production migration reconciliation

**Project:** `ijhrjrmqmqlwqnwwfoqp`  
**Snapshot:** 2026-12-21  
**Purpose:** Preserve the exact migration history recorded by production and prevent accidental replay of legacy local migration files.

## Verified facts

- Production migration history contains **60 entries**.
- Every production history version now has a repository SQL file named `<version>_<recorded-name>.sql`.
- Each migration-history row has exactly one stored SQL statement array element. The repository files were restored from `supabase_migrations.schema_migrations.statements[1]`, not reconstructed from current schema.
- Spot checks against production for versions `20261219045004`, `20261219052607`, and `20261221044450` confirmed byte-for-byte identical SQL contents.
- Production migration history was read only. No production DDL, migration repair, `db push`, or migration application was performed.

## Exact production migration manifest

| Production version | Recorded migration name | Repository source |
|---|---|---|
| `20261217085421` | `profiles_bootstrap` | `supabase/migrations/20261217085421_profiles_bootstrap.sql` |
| `20261217085427` | `facehub_social_foundation` | `supabase/migrations/20261217085427_facehub_social_foundation.sql` |
| `20261217085431` | `social_foreign_key_indexes` | `supabase/migrations/20261217085431_social_foreign_key_indexes.sql` |
| `20261217085436` | `social_notifications_and_channel_membership` | `supabase/migrations/20261217085436_social_notifications_and_channel_membership.sql` |
| `20261217085441` | `secure_conversation_membership_lookup` | `supabase/migrations/20261217085441_secure_conversation_membership_lookup.sql` |
| `20261217085447` | `secure_message_media_access` | `supabase/migrations/20261217085447_secure_message_media_access.sql` |
| `20261217085452` | `pages_channels_online` | `supabase/migrations/20261217085452_pages_channels_online.sql` |
| `20261217085515` | `channel_membership_policy_cleanup` | `supabase/migrations/20261217085515_channel_membership_policy_cleanup.sql` |
| `20261217230640` | `facehub_stories_cloud_sync` | `supabase/migrations/20261217230640_facehub_stories_cloud_sync.sql` |
| `20261218031434` | `profile_about_cloud_persistence` | `supabase/migrations/20261218031434_profile_about_cloud_persistence.sql` |
| `20261218032300` | `20261218034000_enforce_post_visibility_for_media` | `supabase/migrations/20261218032300_20261218034000_enforce_post_visibility_for_media.sql` |
| `20261218103405` | `20261217100000_page_branding` | `supabase/migrations/20261218103405_20261217100000_page_branding.sql` |
| `20261218103410` | `20261218150000_page_admin_publishing_and_delegation` | `supabase/migrations/20261218103410_20261218150000_page_admin_publishing_and_delegation.sql` |
| `20261218103415` | `20261218150100_page_post_reactions_comments` | `supabase/migrations/20261218103415_20261218150100_page_post_reactions_comments.sql` |
| `20261218103420` | `20261218150200_page_admin_management_rpc` | `supabase/migrations/20261218103420_20261218150200_page_admin_management_rpc.sql` |
| `20261218103424` | `20261218150300_protect_page_owner_membership` | `supabase/migrations/20261218103424_20261218150300_protect_page_owner_membership.sql` |
| `20261218103429` | `20261218151000_fix_page_admin_policy_recursion` | `supabase/migrations/20261218103429_20261218151000_fix_page_admin_policy_recursion.sql` |
| `20261218103433` | `20261218152000_page_post_reposts` | `supabase/migrations/20261218103433_20261218152000_page_post_reposts.sql` |
| `20261218103438` | `20261218153000_page_post_repost_counts` | `supabase/migrations/20261218103438_20261218153000_page_post_repost_counts.sql` |
| `20261218103442` | `20261218161000_page_media_cleanup_queue` | `supabase/migrations/20261218103442_20261218161000_page_media_cleanup_queue.sql` |
| `20261218103548` | `harden_page_admin_access` | `supabase/migrations/20261218103548_harden_page_admin_access.sql` |
| `20261218135030` | `social_creation_uniqueness_and_private_channel_access` | `supabase/migrations/20261218135030_social_creation_uniqueness_and_private_channel_access.sql` |
| `20261218135038` | `normalize_social_identity_whitespace` | `supabase/migrations/20261218135038_normalize_social_identity_whitespace.sql` |
| `20261219000418` | `profile_viewing_privacy` | `supabase/migrations/20261219000418_profile_viewing_privacy.sql` |
| `20261219000519` | `profile_view_privacy_cleanup` | `supabase/migrations/20261219000519_profile_view_privacy_cleanup.sql` |
| `20261219023731` | `friends_system` | `supabase/migrations/20261219023731_friends_system.sql` |
| `20261219023735` | `profiles_username_search` | `supabase/migrations/20261219023735_profiles_username_search.sql` |
| `20261219034341` | `facehub_channel_sign_messages` | `supabase/migrations/20261219034341_facehub_channel_sign_messages.sql` |
| `20261219034345` | `facehub_page_setup_metadata` | `supabase/migrations/20261219034345_facehub_page_setup_metadata.sql` |
| `20261219034350` | `facehub_story_schema_and_authorization` | `supabase/migrations/20261219034350_facehub_story_schema_and_authorization.sql` |
| `20261219034356` | `facehub_text_story_constraints` | `supabase/migrations/20261219034356_facehub_text_story_constraints.sql` |
| `20261219034705` | `messenger_voice_video_calls` | `supabase/migrations/20261219034705_messenger_voice_video_calls.sql` |
| `20261219034737` | `page_posts_updated_at` | `supabase/migrations/20261219034737_page_posts_updated_at.sql` |
| `20261219043920` | `20261219152000_affinity_close_friends` | `supabase/migrations/20261219043920_20261219152000_affinity_close_friends.sql` |
| `20261219043924` | `20261219153000_affinity_slot_concurrency` | `supabase/migrations/20261219043924_20261219153000_affinity_slot_concurrency.sql` |
| `20261219043928` | `20261219161000_harden_affinity_event_awards` | `supabase/migrations/20261219043928_20261219161000_harden_affinity_event_awards.sql` |
| `20261219043934` | `20261219162000_harden_affinity_request_lifecycle` | `supabase/migrations/20261219043934_20261219162000_harden_affinity_request_lifecycle.sql` |
| `20261219043938` | `20261219163000_affinity_event_and_block_hardening` | `supabase/migrations/20261219043938_20261219163000_affinity_event_and_block_hardening.sql` |
| `20261219045004` | `fix_conversation_creator_membership_rls` | `supabase/migrations/20261219045004_fix_conversation_creator_membership_rls.sql` |
| `20261219052607` | `20261219171000_allow_safe_messenger_bootstrap_rollback` | `supabase/migrations/20261219052607_20261219171000_allow_safe_messenger_bootstrap_rollback.sql` |
| `20261219052611` | `20261219172000_enable_messenger_message_realtime` | `supabase/migrations/20261219052611_20261219172000_enable_messenger_message_realtime.sql` |
| `20261219052616` | `20261219173000_add_messenger_media_type` | `supabase/migrations/20261219052616_20261219173000_add_messenger_media_type.sql` |
| `20261219052620` | `20261219174000_create_messenger_conversations_atomically` | `supabase/migrations/20261219052620_20261219174000_create_messenger_conversations_atomically.sql` |
| `20261219065754` | `enable_messenger_inbox_realtime` | `supabase/migrations/20261219065754_enable_messenger_inbox_realtime.sql` |
| `20261219065802` | `allow_direct_messages_to_nonfriends` | `supabase/migrations/20261219065802_allow_direct_messages_to_nonfriends.sql` |
| `20261219071726` | `profile_video_covers` | `supabase/migrations/20261219071726_profile_video_covers.sql` |
| `20261219071735` | `allow_channel_creator_delete` | `supabase/migrations/20261219071735_allow_channel_creator_delete.sql` |
| `20261219072306` | `messenger_unread_inbox_summary` | `supabase/migrations/20261219072306_messenger_unread_inbox_summary.sql` |
| `20261219075556` | `20261219180000_background_push_notifications` | `supabase/migrations/20261219075556_20261219180000_background_push_notifications.sql` |
| `20261219080552` | `20261219180100_enable_notification_realtime` | `supabase/migrations/20261219080552_20261219180100_enable_notification_realtime.sql` |
| `20261219080556` | `20261219180200_harden_push_device_privileges` | `supabase/migrations/20261219080556_20261219180200_harden_push_device_privileges.sql` |
| `20261219143220` | `20261219201000_advisor_security_and_fk_index_fixes` | `supabase/migrations/20261219143220_20261219201000_advisor_security_and_fk_index_fixes.sql` |
| `20261219143227` | `20261219220000_harden_function_search_paths_and_rls_initplans` | `supabase/migrations/20261219143227_20261219220000_harden_function_search_paths_and_rls_initplans.sql` |
| `20261219153212` | `messenger_shared_items_and_atomic_reactions` | `supabase/migrations/20261219153212_messenger_shared_items_and_atomic_reactions.sql` |
| `20261220003903` | `persistent_feed_reposts` | `supabase/migrations/20261220003903_persistent_feed_reposts.sql` |
| `20261220063024` | `enable_feed_post_realtime` | `supabase/migrations/20261220063024_enable_feed_post_realtime.sql` |
| `20261220063029` | `post_reposts_user_feed_index` | `supabase/migrations/20261220063029_post_reposts_user_feed_index.sql` |
| `20261221022501` | `messenger_global_presence` | `supabase/migrations/20261221022501_messenger_global_presence.sql` |
| `20261221044450` | `facehub_firebase_identity_link` | `supabase/migrations/20261221044450_facehub_firebase_identity_link.sql` |
| `20261221044455` | `prevent_duplicate_active_calls` | `supabase/migrations/20261221044455_prevent_duplicate_active_calls.sql` |

## Remaining repository files

The branch currently has 125 SQL files in `supabase/migrations/`:
- 60 exact production-history files listed above.
- 63 legacy/local files whose version prefixes do not occur in the production ledger.
- 2 new draft hardening migrations:
  - `20261221090000_protect_profile_firebase_identity.sql`
  - `20261221091000_restore_missing_page_channel_messenger_guards.sql`

The 63 legacy/local files have version prefixes absent from the production ledger; that does **not** prove their SQL is absent from the live schema. For example, production currently has the profile About columns `work`, `education`, `hometown`, `relationship`, and `status_note`, although the related local migration versions are not in the ledger. This indicates schema changes may have been applied out-of-band or recorded under different sources. Their SQL may overlap with, precede, or contain changes not represented by the exact production set. Do not run `supabase db push` while they remain in the migration directory: Supabase CLI may treat them as pending. Do not delete, rename, archive, or mark them applied until each has been compared with the 60 exact production sources and current schema, and a clean local reset plan is reviewed.

## Deployment stop conditions

1. Keep PR #142 draft and unmerged.
2. Do not run `supabase db push`, `migration repair`, production DDL, or Edge Function deployment.
3. Review all 63 legacy/local files and identify exact duplicates, superseded migrations, and unique unapplied changes.
4. Decide how to retain useful historical source outside the active migration directory while keeping a reproducible clean local database build.
5. Only then run the disposable local reset and complete the SQL regression suite.
6. Apply the two new hardening migrations only through a separately reviewed and approved deployment plan.

**This manifest is a source-control reconciliation aid, not deployment authorization.**
