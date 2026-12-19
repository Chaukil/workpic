# Build và gộp file phát hành

Tất cả 21 form chiếm **90% chiều rộng và chiều cao màn hình**, bỏ giới hạn chiều rộng
640/820/1200 px cũ. Tiêu đề và nút cuối luôn nằm ngoài vùng cuộn nội dung. Trên máy tính,
Thông tin tài khoản và Cài đặt chia cột; nội dung job/checklist đặt cạnh nhau;
Hướng dẫn chia ba cột. Trên màn hình nhỏ các khung tự xếp lại để đọc và thao tác dễ hơn.


## Build and publish

Run `npm.cmd ci` and `npm.cmd run build` to regenerate `dist/`.
Publish `dist/index.html`, `dist/sw.js` and `dist/pet-portraits.webp` when using the bundled version.
Do not upload `node_modules/` or `.artifacts/` to GitHub or hosting.

The source version requires `index.html`, `app.js`, `styles.css` and `sw.js` together.
Keep `start-server.pyw` and `serve-work-hours.ps1` for the local IBM work-hours service.

## Pet artwork updates

After changing a pet model, regenerate the affected atlas cells before building. For a level 40 redesign, replace the branch keys in this PowerShell example.

```powershell
$env:ADMIN_UI_PREVIEW='1'
node tools.mjs test:ui --pet-portraits --portrait-ascended --portrait-finals=fish,beast
npm.cmd run build
```

Update the atlas cache version in `styles.css` and publish the rebuilt atlas with the page. The guide, battle history and ranking fallback use this atlas. The ranking thumbnails and 3D preview render from the current model.

## Verification

`npm.cmd test` runs the logic and lifecycle checks.
`npm.cmd run test:ui` checks the forms in Chrome/Edge.
These checks do not sign into the live Firebase project.

Excel libraries load only when importing a spreadsheet.
Those actions require internet access to their existing CDN.

All signed-in accounts use the same application features.
No administrator email or application permission gate remains.

Build and all verification code live in `tools.mjs`. Use the npm commands above;
`npm.cmd run test:performance` runs browser rendering/performance checks.
The runtime files remain `app.js` and `sw.js`; no extra JS files are needed for publishing.

## Shared notes

The notes panel uses the existing Firebase project and the `sharedNotes` collection.
It shows the latest 100 notes in real time. Image attachments are resized to at most
1400 pixels and embedded as JPEG; a note is limited to 750 KB and 20,000 text characters.
The sender and server timestamp are saved with each note. No job is created.

All signed-in users share the same notes feed. The requested policy gives every
signed-in user read/write access to sharedNotes, with no role or department filter.

Live Firestore rules are not included in this workspace and have not been deployed.
Open https://console.firebase.google.com/project/workpic-eb555/firestore/rules,
add this match inside the existing /databases/{database}/documents block and Publish.
Replace an existing sharedNotes block if present; keep all other rules intact:

```text
match /sharedNotes/{noteId} {
  allow read, write: if request.auth != null;
}
```

Browser tests mock Firestore, including send failures and sign-out cleanup; they do
not write sample notes into the live shared collection or deploy security rules.

## Attendance companion

Each account stores `attendancePet` on its existing user profile. The profile is
chosen consistently by document ID when legacy duplicate profiles exist. Check-in,
feeding and resurrection use transactions to read the latest state before writing;
the app never reports a successful check-in when the write fails.

Days reset at midnight in Asia/Bangkok (UTC+7). One account-wide check-in per day
grants one XP to every living pet. Food grants one XP to the selected pet and is
allowed at most once every two hours, based on a persisted `lastFedAt`. Ten XP
unlock the next form. The pet dies 72 hours after its latest check-in, or birth
if it has never checked in. Clicking a dead pet resurrects it and resets evolution.
Both the initial and resurrected egg hatch one hour after birth. These times are
stored as timestamps, so hatching and absence are evaluated correctly after closing
and reopening the app. Feeding never updates the attendance death deadline;
crossing midnight does not reset the feeding cooldown. Legacy records without
`feedingXp` start at zero food XP; legacy `fedOn` dates lack precise feeding times
and are interpreted as midnight in UTC+7 until a new feed records `lastFedAt`.

The companion uses the same pinned Three.js version as the existing visual effects,
with a small transparent WebGL canvas and a lightweight vector fallback. Hover/focus
pauses roaming. Sign-out stops the renderer, timers and profile listener.
Models are procedural Three.js geometry, not scanned or sculpted GLB assets.
Smooth implicit surfaces join dinosaur torso, neck and skull; curved tube meshes
form tails, limbs and claws. Fish use tapered profiles, fin rays and gill folds.
Generated color/relief textures add scales, while sharks and whales use smoother
skin. Textures and geometries are disposed on each model change and sign-out.
Fish and marine dinosaurs swim, land dinosaurs/dragons walk along the viewport
floor, and bird forms fly in the upper viewport. Cats, tigers and lions also walk.
Eggs and dead pets rest; reduced-motion mode stops roaming and articulation.

Levels 1–9 are shared, ending with the ray. At 80 XP (level 9), users
unlock eleven branches, including Arthropods, Arctic Animals, Savanna Animals,
Wetland Reptiles and Higher Plants. Each branch has twenty distinct forms at
levels 10–29, a divine form at level 30 (290 XP) and an ascended portrait
at level 40 (390 XP). Each pet keeps its chosen
branch; transactions persist the selected
`branch` in the same profile. Level 40 grants 4,000 extra battle HP. Guardian
strength uses ×1 through level 29, ×1.5 at levels 30–39 and ×2 at level 40,
subject to existing combat caps. Legacy profiles without a branch retain all
check-ins and display the ray until a branch is chosen. Resurrection resets the
branch along with evolution; admin revival that keeps progress retains it.
Floating canvas size follows species scale and is bounded by viewport dimensions.
The admin panel selects the branch before offering its higher level forms.
Admin action handlers are bound once. While an action is pending, only its
clicked button has a busy indicator; other buttons retain their visual styling
and are guarded against activation, and target selectors are temporarily locked.
The selected action starts one transaction with at most one `transaction.update`.
No-op level/branch/hatch/revival/egg choices skip network access, and stale server
state is rechecked before deciding whether to update. Failed actions do not write
or remain locked. Pending choices in unrelated dropdowns are retained. Level and
branch changes do not perform attendance, feeding or revival; branch selection
does not hatch an egg or add XP. Explicit level application to an egg materializes
that level, while the existing max-level one-egg reward stays in the same update.
Branch selection uses a separate native dialog. Its launcher is hidden below
level 9, and opening is guarded by readiness, life state and branch eligibility.
When an eligible pet without a branch is viewed in the care form, the picker is
prompted once per life/session; dismissing it does not reopen it on timer ticks.
Users may reopen it with the care form's branch button, and successful selection
closes only the picker. Closing care/signing out closes the picker too.
The care form's visibility switch hides only the floating pet, retaining its
preview, attendance, feeding and aging. The preference is stored per account in
local storage and makes no Firestore writes. Hidden floating models skip GPU
drawing unless displayed in the care preview.

The profile's `attendancePet` retains its version-1 shape for the newest pet and
stores other pets as flat records in `companions`, with stable IDs. The same root
stores account-wide `attendanceDay`/`attendanceAt`. Household transitions run in a
single Firestore transaction: daily check-in updates all living pets once, while
feeding/renaming/branch/revival target a stable pet ID. A pet that reaches level 30
is marked with `eggGrantedAt` and grants exactly one new egg per life. The mature
pet is retained and the egg becomes the newest root pet. Startup initializes this
reward for legacy max-level pets exactly once. Completed pets continue to require
attendance and may be fed. Resurrection resets progression and its egg reward,
retaining the name/identity. Existing dead pets are not revived by household
attendance. No automatic feed or per-second Firestore write was added.
The game care screen lists the full collection; users select one pet to rename,
feed or view in the main 3D preview. Up to four pets (selected plus three companions)
roam simultaneously, each with independent animation and bounded WebGL resources.
Hiding pets/sign-out disposes companion renderers. The collection is not limited
by that on-screen renderer budget. The admin picker selects a pet within a user.

Weight is stored as integer `weightGrams`. New eggs start at zero; every valid
two-hour feed adds 200 grams in addition to its existing one XP. Attendance adds
XP but no weight. Absence leaves weight intact and the pet dies after 72 hours
without checking in. Weight never falls below zero. Previously stored weight
is used as-is, including old deductions. Legacy records without weight derive
it from their feed count at 200 grams per feed. Revival and egg resets set weight
to zero. The Firebase Functions build shares the same weight calculation.

The separate weight comparison dialog reuses the existing users-directory
snapshot, with no new polling/query or write per render. It includes users whose
most recent actual attendance or feed occurred less than seven rolling days ago;
at exactly seven days they are omitted. Born-at, rename and generic updated-at
timestamps do not qualify a user. Modern household records use `attendanceAt`
for actual attendance so an admin level edit cannot qualify an offline user.
Legacy profiles fall back to pet attendance/feed timestamps. Each owned pet is a
row, ordered by living status, then level, then weight. Dead pets remain
visible last without ranks. A branch filter and own-user highlighting are included.
Comparison refreshes on directory snapshots, local pet changes and minute ticks
while open, using the same weight projection as care and roster cards.
Each comparison row includes a thumbnail captured from the same Three.js model
and current form/level/death state as that user's pet. One hidden renderer processes
thumbnail requests sequentially, deduplicating shared appearances and caching up
to 96 PNG/data images in memory. It is disposed when the comparison closes or the
account signs out. An SVG fallback is used when WebGL is unavailable. No thumbnail
is uploaded to Firebase, and creating/refiltering images does not write profiles.

Settings are compact and no longer include sample notifications, the delayed
diagnostic scheduler, test feedback buttons or the Windows-settings link. Existing
job desktop delivery/snooze logic remains intact. The permission warning can still
request browser notification permission, without sending a sample notification.

`node --use-system-ca tools.mjs test:ui --pet` additionally checks all 90 egg/creature
forms with real WebGL and saves the preview to `.artifacts/attendance-pet-stages.png`.
Regular UI tests use a fake Firebase backend; live profile permissions are not deployed
or changed by these tests.

Pet nicknames are plain text, normalized to at most 30 Unicode code points, and
saved only on explicit form submission. Empty names fall back to the species.
Evolution, normal resurrection and admin egg resets retain the nickname.

### Firestore traffic audit (2026-11-19)

The supplied 429 log identifies `documents:batchGet`, `resource-exhausted`, and
the pet startup transaction. It shows a failed read, not evidence that admin
writes exhausted the write quota. Exact exhausted quota and project totals
require Firebase/Google Cloud Usage; no live usage console was accessed.

| Data path | When writes occur |
| --- | --- |
| users / attendancePet | One-time missing-pet initialization; explicit check-in, feeding, resurrection, branch, nickname or admin actions |
| users / account settings and calendar | Registration, profile/settings changes and personal calendar edits |
| jobs, quickJobs, overrides | Explicit creation, edit, transfer, completion, snooze and checklist actions |
| transfer requests and notifications | Explicit assignment/transfer workflow actions |
| work hours, days off, departments | Explicit edit/import/delete actions; imports can write multiple records |
| Pet animation, egg countdown, evolution status, rain water | No Firestore writes from timers; water uses local storage |

Pet startup reuses the canonical profile from authentication. It subscribes to
its profile separately only when the directory does not supply that document.
The active jobs listener replaces the login connection probe. The admin picker,
assignment, presenter picker, days-off picker and statistics reuse the directory
snapshot when available. Shared notes retain a single listener capped at 100
notes to support the unread badge. Quick jobs subscribe to open or invited jobs and
jobs created in the last 30 days, with a compatibility fallback if Firestore
reports a missing index. Duplicate days off are merged in the view and removed
when explicitly deleting their day.

After a resource-exhausted response, new pet requests are paused for five minutes
across tabs in the same browser. The pause limits retries. Project quota is
controlled by Firestore. Tests use fake backends and do not measure live usage.

The existing realtime users-directory listener remains a read amplification point:
each user document change (including a pet update) is read by clients listening to
that collection. No pet fields were migrated to a new collection, and rules were
not changed. Separating pets from public directory metadata would require a
data/rules migration; the current patch reduces redundant startup/admin reads.

Pet challenges use `petBattles/{id}` and `users/{uid}.petBattleLocks`. Each player
reserves their own virtual grams in a transaction; acceptance reserves the other
stake. Commit/reveal hashes hide rock-paper-scissors choices until both commit.
The server timestamp anchors a deterministic alternating fight locally, without
Firestore writes per animation frame or combat turn. Claims update only the
claimant's profile and are idempotent; an offline player claims on returning.
Unaccepted invitations expire after ten minutes; RPS expires after two minutes
and refunds both stakes. Closing the dialog does not cancel an accepted match.
Incoming invitations reuse directory lock metadata and individual battle document
listeners. Successful settlements and dismissed invitations release their listeners.
The simulated new-room flow uses 10 transaction document reads and 10 document
writes across create, accept, both ready actions and both settlements. The earlier
flow used 13 transaction reads for those actions. These counts exclude listeners,
security-rule reads and retries. Repeated ready or claim actions already reflected
locally launch no new transaction.

Remaining broad reads include the live users directory, historical days off and
the all-jobs statistics view. If the Firebase Usage chart shows reads concentrated
around pet updates, move frequently updated pet state out of public user profiles
and subscribe to invitations addressed to each participant. That requires a
coordinated data and rules migration.

Battle tests use two simulated clients and real browser/WebGL rendering. Live
Firebase access has not been tested. Existing rules must permit participant access
to `petBattles` and owned profile updates; no deployed rules were overwritten.
Firestore-only Bot matches are simulated locally and settle in one transaction
when the match ends. A bounded `petBotClaims` marker prevents ordinary retries
from paying twice, but clients control the simulation and can alter their data.
This is not server-authoritative anti-cheat.

### Pet Control Center permissions

The control center updates `attendancePet` for care and `petBotDailyBattles`
for extra attempts of any difficulty, including Siêu khó.
If your deployed rules already use `validAdminBotGrant()`, edit that function
in [Firestore Rules](https://console.firebase.google.com/project/workpic-eb555/firestore/rules).
Replace its `after.keys().hasOnly(...)` condition with the following conditions
and publish. Omitted timestamps are treated as null for older profiles.

```firestore
        && after.keys().hasOnly(['day', 'easy', 'medium', 'hard', 'extreme', 'bonus', 'nextRecoveryAt'])
        && after.get('nextRecoveryAt', null) == previous.get('nextRecoveryAt', null)
```

The control center preserves the stored counters and recovery timestamp for
the current day. On the first grant of a new day it starts with zero used
attempts and grants the selected bonus. The existing rule still limits a
grant to 1–100 attempts in one difficulty.

For older deployments without the pet admin care rule, add the care rule below.
In [Firestore Rules](https://console.firebase.google.com/project/workpic-eb555/firestore/rules),
add this rule inside the existing `match /users/{userId}` block and publish.
Replace `ADMIN_AUTH_UID` with the Firebase Authentication UID for
`chauchikil01@gmail.com` from the Authentication Users tab. Keep the existing
rules for profile owners and other collections.

```firestore
allow update: if request.auth != null
  && request.auth.uid == "ADMIN_AUTH_UID"
  && request.resource.data.attendancePet is map
  && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['attendancePet']);

```

### Firestore-only pet mode

The browser uses Firestore directly; Cloud Functions deployment and callable CORS
are not required. Pet data and human battles stay in `users` and `petBattles`.
The member list is fetched once per sign-in rather than kept in a real-time
collection listener. Opening rankings reads `users` once and builds the ordered
result locally; the UI displays 20 rows at a time and caches the result for one
minute. While ranking is open, document listeners track the first 20 ranked
profiles only; they are removed when the dialog closes. This keeps changes to
those profiles live without listening to the whole collection. A newly active
member or profile not in those first 20 requires reopening/refreshing the ranking
to enter the in-memory result.

Bot matches are local simulations. At completion, one Firestore transaction
updates the player's pet and an idempotency marker in their `users` document.
Because the browser controls the result, users can manipulate Bot rewards.
Server-side verification requires Cloud Functions and is intentionally not used
in this mode. Continue using the existing Firestore Rules for signed-in reads,
owned profile updates, and participant access to `petBattles`; no new collection
or Firebase deployment setup is needed.

New battles include a five-second RPS result intro (`introMs: 5000`) anchored
to `startedAt`; older battles retain their two-second intro. The finish button
is enabled only after the current player's claim has settled. It dismisses the
room on the current device using account-scoped local storage, rather than deleting
the shared document before an offline opponent can claim. Skill particles remain
bounded to 4–16 per turn; species control the effect and model lunge, while levels
increase particle density and glow. Reduced-motion preferences suppress particles.

New allocations use eight fields (attack, magic, defense, physicalReduction,
magicReduction, dodge, luck, health). Level 1 starts at 100 points, levels 2–9
add one point each, and levels 10–30 add two each. Existing
three-field battles remain supported. New combat sums separately mitigated physical
and magic damage; deterministic seeded rolls apply capped dodge (40%) and critical
chance (35%, 1.5x damage), each at 0.5 percentage points per allocated point.
Base maximum HP is 500 plus 100 per level above level 1 and nine per health point.
Direct attack damage uses ×1 for levels 1–29, ×1.5 for levels 30–39,
and ×2 at level 40 before round-to-integer and defensive effects.
Winner claims set the participating pet's `victoryAuraUntil` in the same profile
transaction as payment. Expiry is combat end plus one hour, independent of claim
time; timers merely render it and never extend it or write to Firestore.


### Full Rules for direct Firestore mode

Publish the updated `petBattles` rules in Firestore Database > Rules for both
1v1 and 2v2. Keep the other rules already deployed in the project. This mode
stores pets in `users` and rooms in `petBattles` without calling Firebase
Functions. Each 2v2 player reserves their own stake after the four players are
ready. Players can settle their own results or recover expired stakes on
returning to the app. Existing `petProfiles` documents are owner-readable so the
browser can detect migrated accounts without creating a replacement pet.

If an invited player can see a 2v2 challenge but Firestore denies joining,
check that the active rules include the version 2 `allow update` branch
and its `validTeamUpdate` helpers in the `/petBattles/{battleId}` block below.
Reading an invitation and accepting it require separate permissions.
After publishing the rules, the invited player can click **Tham gia** again
while the invitation is still active. Keep the other deployed collection rules.

```firestore
rules_version = '2';

service cloud.firestore {
  match /databases/{database}/documents {
    function signedIn() {
      return request.auth != null;
    }

    function owns(data, field) {
      return signedIn()
        && data.get(field, '') == request.auth.uid;
    }

    function isPetAdmin() {
      return signedIn()
        && request.auth.uid == 'M5ZnmEC8JdYbSFHN6K5rjK5YMQw1';
    }

    function battleParticipant(data) {
      return signedIn()
        && data.participantUids is list
        && request.auth.uid in data.participantUids;
    }

    function botUsage(data) {
      return data.get('petBotDailyBattles', {});
    }

    function botBonus(data) {
      return botUsage(data).get('bonus', {});
    }

    function ownerKeepsBotBonus() {
      let before = botUsage(resource.data);
      let after = botUsage(request.resource.data);
      return after is map
        && (
          botBonus(request.resource.data) == botBonus(resource.data)
          || (
            after.get('day', '') != before.get('day', '')
            && botBonus(request.resource.data) == {}
          )
        );
    }

    function validBotBonus(bonus) {
      return bonus is map
        && bonus.keys().hasOnly(['easy', 'medium', 'hard', 'extreme'])
        && bonus.get('easy', 0) is int
        && bonus.get('medium', 0) is int
        && bonus.get('hard', 0) is int
        && bonus.get('extreme', 0) is int
        && bonus.get('easy', 0) >= 0
        && bonus.get('medium', 0) >= 0
        && bonus.get('hard', 0) >= 0
        && bonus.get('extreme', 0) >= 0;
    }

    function onlyOneBotBonusIncreased(before, after) {
      let easy = after.get('easy', 0) - before.get('easy', 0);
      let medium = after.get('medium', 0) - before.get('medium', 0);
      let hard = after.get('hard', 0) - before.get('hard', 0);
      let extreme = after.get('extreme', 0) - before.get('extreme', 0);
      let total = easy + medium + hard + extreme;
      return easy >= 0 && medium >= 0 && hard >= 0 && extreme >= 0
        && total >= 1 && total <= 100
        && (easy == total || medium == total || hard == total || extreme == total);
    }

    function validAdminBotGrant() {
      let before = botUsage(resource.data);
      let after = botUsage(request.resource.data);
      let sameDay = after.get('day', '') == before.get('day', '');
      let previous = sameDay ? before : {};
      let oldBonus = previous.get('bonus', {});
      let newBonus = after.get('bonus', {});
      return request.resource.data.diff(resource.data).affectedKeys()
          .hasOnly(['petBotDailyBattles'])
        && after is map
        && after.keys().hasAll(['day', 'easy', 'medium', 'hard', 'bonus'])
        && after.keys().hasOnly(['day', 'easy', 'medium', 'hard', 'extreme', 'bonus', 'nextRecoveryAt'])
        && after.get('nextRecoveryAt', null) == previous.get('nextRecoveryAt', null)
        && after.day is string
        && after.day.matches('^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        && after.easy is int
        && after.medium is int
        && after.hard is int
        && after.get('extreme', 0) is int
        && after.easy == previous.get('easy', 0)
        && after.medium == previous.get('medium', 0)
        && after.hard == previous.get('hard', 0)
        && after.get('extreme', 0) == previous.get('extreme', 0)
        && validBotBonus(oldBonus)
        && validBotBonus(newBonus)
        && onlyOneBotBonusIncreased(oldBonus, newBonus);
    }

    match /users/{id} {
      allow read: if signedIn();

      allow create: if owns(request.resource.data, 'uid')
        && botBonus(request.resource.data) == {};

      allow update: if owns(resource.data, 'uid')
        && request.resource.data.uid == resource.data.uid
        && ownerKeepsBotBonus();

      allow update: if isPetAdmin()
        && request.resource.data.attendancePet is map
        && request.resource.data.diff(resource.data).affectedKeys()
          .hasOnly(['attendancePet']);

      allow update: if isPetAdmin() && validAdminBotGrant();

      allow delete: if false;
    }

    match /petProfiles/{uid} {
      allow get: if signedIn() && request.auth.uid == uid;
      allow list, write: if false;
    }

    match /jobs/{id} {
      allow read: if signedIn();

      allow create: if signedIn()
        && request.resource.data.ownerId is string
        && request.resource.data.ownerId.size() > 0;

      allow update, delete: if signedIn()
        && (
          !('ownerId' in resource.data)
          || owns(resource.data, 'ownerId')
        );
    }

    match /sharedNotes/{noteId} {
      allow read, write: if signedIn();
    }

    match /petBattles/{battleId} {
      allow get: if signedIn()
        && (
          !exists(/databases/$(database)/documents/petBattles/$(battleId))
          || battleParticipant(resource.data)
        );

      allow list: if signedIn()
        && request.query.limit != null
        && request.query.limit <= 50
        && request.auth.uid in resource.data.participantUids;

      allow create: if signedIn()
        && request.resource.data.version == 1
        && request.resource.data.challengerUid == request.auth.uid
        && request.resource.data.opponentUid is string
        && request.resource.data.opponentUid.size() > 0
        && request.resource.data.opponentUid != request.auth.uid
        && request.resource.data.participantUids == [
          request.auth.uid,
          request.resource.data.opponentUid
        ]
        && request.resource.data.status == 'invited'
        && request.resource.data.stakeGrams is int
        && request.resource.data.stakeGrams >= 100
        && request.resource.data.stakeGrams % 100 == 0
        && request.resource.data.players is list
        && request.resource.data.players.size() == 1
        && request.resource.data.players[0].uid == request.auth.uid
        && request.resource.data.createdAt == request.time
        && request.resource.data.rpsRound == 0
        && request.resource.data.commits == {}
        && request.resource.data.reveals == {}
        && request.resource.data.claims == {}
        && request.resource.data.turns == []
        && request.resource.data.maxHp == []
        && request.resource.data.winnerUid == null
        && request.resource.data.startedAt == null;

      allow update: if battleParticipant(resource.data)
        && resource.data.version == 1
        && request.resource.data.version == resource.data.version
        && request.resource.data.challengerUid == resource.data.challengerUid
        && request.resource.data.opponentUid == resource.data.opponentUid
        && request.resource.data.participantUids == resource.data.participantUids
        && request.resource.data.stakeGrams == resource.data.stakeGrams
        && request.resource.data.createdAt == resource.data.createdAt
        && request.resource.data.createdMs == resource.data.createdMs
        && request.resource.data.expiresAt == resource.data.expiresAt
        && request.resource.data.status in [
          'invited', 'ready', 'rps', 'fighting',
          'finished', 'rejected', 'cancelled', 'expired'
        ];

      allow create: if battleParticipant(request.resource.data)
        && request.resource.data.version == 2
        && request.resource.data.mode == 'teams'
        && request.resource.data.challengerUid == request.auth.uid
        && validTeamInvites(request.resource.data.participantUids)
        && request.resource.data.get('openSeats', false) == true
        && request.resource.data.slots == [request.auth.uid, null, null, null]
        && request.resource.data.status == 'lobby'
        && request.resource.data.createdAt == request.time
        && validTeamStake(request.resource.data.stakeGrams)
        && request.resource.data.joined.keys().hasOnly([request.auth.uid])
        && request.resource.data.joined[request.auth.uid] == true
        && request.resource.data.ready == {}
        && request.resource.data.participantUids.removeAll([request.auth.uid])
          .hasAll(request.resource.data.get('inviteExpires', {}).keys())
        && request.resource.data.get('bots', {}) == {}
        && request.resource.data.funded == {}
        && request.resource.data.claims == {}
        && request.resource.data.commits == {}
        && request.resource.data.reveals == {}
        && request.resource.data.players == []
        && request.resource.data.turns == [];

      function validTeamStake(stake) {
        return stake is int && stake >= 100 && stake % 100 == 0
          && stake <= 4503599627370495;
      }

      function validTeamInvites(members) {
        return members is list && members.size() >= 1 && members.size() <= 50
          && members.toSet().size() == members.size();
      }

      function validTeamSeats(before, after) {
        let occupied = after.slots.removeAll([null]);
        let botKeys = after.get('bots', {}).keys();
        let humans = occupied.removeAll(botKeys);
        return after.slots.size() == 4
          && botKeys.size() <= 3
          && botKeys.hasOnly(['team-bot-0', 'team-bot-1', 'team-bot-2', 'team-bot-3'])
          && occupied.hasAll(botKeys)
          && (after.get('bots', {}) == before.get('bots', {})
            || (before.status == 'lobby' && request.auth.uid == before.challengerUid))
          && (before.status != 'lobby'
            ? after.slots == before.slots && after.get('openSeats', false) == before.get('openSeats', false)
            : after.get('openSeats', false) == true
              && humans.toSet() == after.joined.keys().toSet()
              && occupied.size() == after.joined.size() + botKeys.size()
              && after.participantUids.hasAll(humans)
              && (after.status != 'funding' || occupied.size() == 4));
      }

      function validTeamTransition(before, after) {
        return before == after
          || (before == 'lobby' && after in ['funding', 'expired', 'cancelled'])
          || (before == 'funding' && after in ['team-rps', 'expired'])
          || (before == 'team-rps' && after == 'team-target')
          || (before == 'team-target' && after == 'fighting')
          || (before == 'fighting' && after == 'finished');
      }

      function validTeamFunding(before, after) {
        let uid = request.auth.uid;
        let paid = after.funded.keys();
        let humans = before.slots.removeAll(before.get('bots', {}).keys());
        let complete = paid.hasAll(humans);
        return before.version == 2 && before.mode == 'teams'
          && uid in humans && uid in before.ready && !(uid in before.funded)
          && after.funded.diff(before.funded).affectedKeys().hasOnly([uid])
          && after.funded[uid].uid == uid
          && after.funded[uid].petId == before.ready[uid].petId
          && (complete
            ? after.status == 'team-rps' && after.players.size() == 4
              && after.diff(before).affectedKeys().hasOnly(['funded', 'players', 'status', 'phaseDeadline'])
            : after.status == 'funding' && after.diff(before).affectedKeys().hasOnly(['funded']));
      }

      function validTeamUpdate(before, after) {
        return before.version == 2 && after.version == 2
          && before.mode == 'teams' && after.mode == 'teams'
          && after.challengerUid == before.challengerUid
          && validTeamInvites(after.participantUids)
          && (after.participantUids == before.participantUids
            || (before.status == 'lobby' && after.status == 'lobby'
              && request.auth.uid == before.challengerUid
              && after.participantUids.size() == before.participantUids.size() + 1
              && after.participantUids.hasAll(before.participantUids)))
          && validTeamSeats(before, after)
          && after.createdAt == before.createdAt && after.createdMs == before.createdMs
          && validTeamStake(after.stakeGrams)
          && (after.stakeGrams == before.stakeGrams
            || (before.status == 'lobby' && request.auth.uid == before.challengerUid))
          && (after.status != 'cancelled' || before.status == 'cancelled'
            || request.auth.uid == before.challengerUid)
          && validTeamTransition(before.status, after.status)
          && validTeamInviteUpdate(before, after)
          && after.joined.diff(before.joined).affectedKeys().hasOnly([request.auth.uid])
          && after.funded.diff(before.funded).affectedKeys().hasOnly([request.auth.uid])
          && after.claims.diff(before.claims).affectedKeys().hasOnly([request.auth.uid])
          && after.xpChanges.diff(before.xpChanges).affectedKeys().hasOnly([request.auth.uid])
          && after.targets.diff(before.targets).affectedKeys().hasOnly([request.auth.uid])
          && (before.status in ['lobby', 'funding'] || after.players == before.players)
          && (before.status in ['lobby', 'funding', 'team-rps', 'team-target']
            || (!after.diff(before).affectedKeys().hasAny(['turns', 'winnerTeam'])));
      }

      function validTeamInviteUpdate(before, after) {
        let oldInvites = before.get('inviteExpires', {});
        let newInvites = after.get('inviteExpires', {});
        let changed = newInvites.diff(oldInvites).affectedKeys();
        return changed.size() == 0
          || (before.status == 'lobby' && after.status == 'lobby'
            && after.participantUids.hasAll(newInvites.keys())
            && (request.auth.uid == before.challengerUid
              || (changed.hasOnly([request.auth.uid])
                && oldInvites.get(request.auth.uid, 0) >= 0
                && newInvites.get(request.auth.uid, 1) == -oldInvites.get(request.auth.uid, 0))));
      }

      allow update: if battleParticipant(resource.data)
        && ((
          resource.data.version == 2 && resource.data.mode == 'teams'
          && resource.data.status in ['lobby', 'funding']
          && request.resource.data.status == 'expired'
          && resource.data.phaseDeadline <= request.time.toMillis()
          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status'])
        ) || (resource.data.status == 'funding'
          && request.resource.data.status in ['funding', 'team-rps']
          ? validTeamFunding(resource.data, request.resource.data)
          : validTeamUpdate(resource.data, request.resource.data)));

      allow delete: if false;
    }

    match /notifications/{id} {
      allow read, delete: if owns(resource.data, 'userId');
      allow create: if signedIn();

      allow update: if owns(resource.data, 'userId')
        && request.resource.data.userId == resource.data.userId;
    }

    match /dayOffs/{id} {
      allow read: if signedIn();
      allow create: if owns(request.resource.data, 'userId');

      allow update: if owns(resource.data, 'userId')
        && request.resource.data.userId == resource.data.userId;

      allow delete: if owns(resource.data, 'userId');
    }

    match /jobDayOverrides/{id} {
      allow read, delete: if owns(resource.data, 'userId');
      allow create: if owns(request.resource.data, 'userId');

      allow update: if owns(resource.data, 'userId')
        && request.resource.data.userId == resource.data.userId;
    }

    match /quickJobs/{id} {
      allow read, write: if signedIn();
    }

    match /transferRequests/{id} {
      allow read, write: if signedIn();
    }

    match /quickJobTransferRequests/{id} {
      allow read, write: if signedIn();
    }

    match /workHours/{id} {
      allow read, write: if signedIn();
    }

    match /departments/{id} {
      allow read, write: if signedIn();
    }

    match /userDirectory/{uid} {
      allow read: if signedIn();
      allow write: if false;
    }

    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```
