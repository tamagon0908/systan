# Security Specification (`users/{userId}` & `sprintLeaderboard/{userId}`)

## Data Invariants
1. `/users/{userId}` can be read and written exclusively by the authenticated, email-verified owner (`request.auth.uid == userId && ownerId == request.auth.uid`). Collection `list` on `/users` is denied.
2. `/sprintLeaderboard/{userId}` contains no PII (no email/phone/address) and supports bounded public reads (`get` and `list` with `limit <= 100`), while creates, updates, and deletes are restricted exclusively to the verified owner (`request.auth.uid == userId && ownerId == request.auth.uid`).
3. `ownerId` and `createdAt` are immutable after document creation, and `updatedAt` must always equal `request.time`.
4. All `stats`, `preferences`, and `sprintLeaderboard` fields enforce strict key allowlists (`hasAll` + `hasOnly`), bounded numeric ranges, and bounded string/list/map sizes.

## Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated write to `/users/uid1` or `/sprintLeaderboard/uid1`, or unauthenticated read of `/users/uid1`.
2. Authenticated user attempting `list` query on `/users` or `get` on `/users/otherUid`.
3. Unbounded `list` query (`limit > 100` or no `limit`) on `/sprintLeaderboard`.
4. Unverified email token (`email_verified: false`) writing to `/users/uid1` or `/sprintLeaderboard/uid1`.
5. Spoofed `ownerId` (`ownerId: "otherUid"`) on create in `/users` or `/sprintLeaderboard`.
6. Shadow/ghost field injection (e.g. `isAdmin: true`, `email: "a@b.com"`) on `/sprintLeaderboard/uid1`.
7. Mutating immutable `ownerId` or `createdAt` on update.
8. Client-forged `updatedAt` timestamp not equal to `request.time`.
9. Oversized `displayName` (>64 chars) or invalid `quizType` (`"cheat"`) on `/sprintLeaderboard/uid1`.
10. Out-of-bounds `bestScore` (`9999` or `-1`) or `bestAccuracy` (`150`) on `/sprintLeaderboard/uid1`.
11. Negative or oversized stats fields (`bestSprintScore: -1`, `jpToEnCorrect: 99999999`) in `/users/uid1`.
12. Unbounded `favoriteWordIds` (>2600 items) or invalid element type (`["bad"]`) in `/users/uid1`.
