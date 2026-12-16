# Rebin 4K Firestore Security Specification

## 1. Data Invariants
1. Only verified system administrators (`rebayavari36@gmail.com` with `email_verified == true` or an existing `/admins/{uid}` entry) can create, update, or delete `/categories/{categoryId}`, `/channels/{channelId}`, or `/admins/{adminId}`.
2. Every `/channels/{channelId}` document MUST reference an existing `/categories/{categoryId}` document via `exists(/databases/$(database)/documents/categories/$(incoming().category_id))`.
3. Public TV/APK clients can read active channels (`resource.data.is_active == 1`) and categories, never inactive/hidden channels (`is_active == 0`) and never `/admins` PII records.
4. All document IDs (`categoryId`, `channelId`, `adminId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 64/128 characters.
5. Immutable fields (`id`, `createdAt`, `uid`) cannot change after creation, and `createdAt`/`updatedAt` must equal `request.time`.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Channel Create**: `request.auth == null` attempting `create /channels/ch-1`.
2. **Non-Admin User Channel Create**: Signed-in user with `email: 'attacker@gmail.com'` attempting `create /channels/ch-1`.
3. **Unverified Admin Email Spoof**: User with `email: 'rebayavari36@gmail.com'` and `email_verified: false` attempting `create /channels/ch-1`.
4. **Shadow Field Injection on Channel**: Admin sending `{ ..., isFeaturedHack: true }` (extra key rejected by `hasOnly`).
5. **Orphaned Category Reference**: Admin creating a channel with `category_id: 'nonexistent-cat'` (rejected by `exists()`).
6. **Oversized Logo / DoW String**: Admin creating a channel with `logo_url` exceeding `65000` chars or `name` exceeding `100` chars.
7. **Invalid Scheme Injection (`javascript:`)**: Admin creating a channel with `stream_url: 'javascript:alert(1)'` (rejected by `^https?://.+`).
8. **ID Poisoning**: Creating `/channels/bad$id..with/spaces` or > 64 char ID (rejected by `isValidId`).
9. **Client Timestamp Forgery**: Creating a channel with client-chosen `createdAt` instead of `request.time`.
10. **Immutable Field Mutation**: Updating a channel with altered `id` or `createdAt` (rejected by update invariant).
11. **Self-Assigned Admin Escalation**: Non-admin attempting `create /admins/$(request.auth.uid)` to grant themselves admin role.
12. **Hidden Channel Scraping (`list`)**: Unauthenticated client running `list /channels` without `where('is_active', '==', 1)` (rejected because rule checks `resource.data.is_active == 1 || isAdmin()`).
