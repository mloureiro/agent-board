# UI API

The tRPC procedures the board's browser app calls, declared as a versioned API so another UI (a desktop client, say) can build on them. The machine API the CLI uses is separate: see [machine-api.md](machine-api.md).

## Transport

- tRPC over HTTP at `/trpc`. Plain JSON, no transformer.
- A query is a GET with the input in the `input` query parameter. A mutation is a POST with a JSON body.
- A POST must carry `Content-Type: application/json`. The server answers 415 to forms and other types.

## Authentication

- On a board with login, the session cookie that sign-in sets. Without a session, only the public procedures answer (`ui.version`, and the `auth.*` procedures that sign in).
- On a board without login (`NO_LOGIN_USER`), every request is that user.

## Version rule

Three numbers in `packages/shared/src/ui/version.mts` describe the API, apart from the machine API's:

| Name             | Meaning                                                          |
| ---------------- | ---------------------------------------------------------------- |
| `UI_API_VERSION` | The version the server speaks. Today 1.                          |
| `MIN_UI_CLIENT`  | The oldest client the server accepts. Today 1.                   |
| `MIN_UI_SERVER`  | The oldest server a UI of this build works with. A UI checks it. |

A client declares its version in the `x-board-ui-api` request header, a positive integer. The header is opt-in: a request without it is never refused. A value that is not a positive integer is answered with 400.

## `ui.version`

A client calls `ui.version` first. It is public, so it answers without a session:

```json
{ "api": 1, "minClient": 1, "features": ["events", "handoff", "machines.key-grant", "keys.rotation"] }
```

The client stops when `api` is below its own `MIN_UI_SERVER`.

## Upgrade required

A request whose header is below `MIN_UI_CLIENT` is refused before any board data is read or written, on every procedure including `ui.version`. The answer is 412 with the message "This app is too old for this board. Update it." and `error.data.upgrade = { "minClient": <number> }`. The client shows that the app must be updated.

## Feature names

An additive change to the API adds a feature name to `ui.version`'s `features` and bumps no number. A client ignores output fields it does not know; a new output field is additive. A client checks for the one name it needs and disables only that part when it is missing. `UI_FEATURE_LABELS` holds the phrase a client shows for each. Today the list is `events` (the live-update stream), `handoff` (signing in a window through another browser), `machines.key-grant` (approving a key for a machine: `machines.grantKey`, `machines.rejectKey` and the `key` field of `machines.list`) and `keys.rotation` (rotating the data key: the `keys.rotation.*` procedures and the `previousKeyId`, `index` and `rotation` fields of `keys.get`).

## Live updates

`GET /api/ui/events` is a stream of server-sent events that says "something on your board changed", so a client need not poll fast. It needs the `events` feature.

- **Auth.** The same as a procedure: the session cookie, or the no-login user. Without a user the answer is 401 `{ "error": "Sign in to use the board." }` and no stream starts.
- **Lines.** `: connected` when it opens, then `event: changed` followed by an empty `data:` line each time the user's board changes, and `: ping` every 25 s. Nothing else is ever written: the stream carries no data, so a client reads the board again with the procedures.
- **What changes it.** A committed mutation of the user, from the browser or the machine API. Reads and machine heartbeats do not. A burst of writes gives one event, half a second after the last. Another user's writes never reach the stream.
- **When it ends.** The user signs out, the session expires or is revoked (checked at each ping on a board with sign-in), the account is deleted (at once), the client leaves, or the server closes. A client that sees it end opens it again, and polls slowly while it is down: a missed event is not replayed.

The bundled web app keeps its own 5 s poll and does not use the stream.

## Procedures

Every procedure of the router, with its kind. A test fails when the router and this list disagree: `UI_PROCEDURES` in `packages/shared/src/ui/procedures.mts`.

### Top level

- `me` (query)
- `revision` (query)

### `account`

- `account.delete` (mutation)
- `account.export` (query)
- `account.import` (mutation)
- `account.summary` (query)

### `agents`

- `agents.shared` (query)

### `auth`

- `auth.config` (query)
- `auth.handoff.approve` (mutation)
- `auth.handoff.describe` (query)
- `auth.handoff.finish` (mutation)
- `auth.handoff.start` (mutation)
- `auth.logout` (mutation)
- `auth.oidc.finish` (mutation)
- `auth.oidc.start` (mutation)
- `auth.passkey.login` (mutation)
- `auth.passkey.loginOptions` (mutation)
- `auth.passkey.signup` (mutation)
- `auth.passkey.signupOptions` (mutation)
- `auth.saml.finish` (mutation)
- `auth.saml.start` (mutation)

### `feeds`

- `feeds.list` (query)
- `feeds.request` (mutation)

### `keys`

- `keys.get` (query)
- `keys.replaceSlots` (mutation)
- `keys.rotation.abort` (mutation)
- `keys.rotation.begin` (mutation)
- `keys.rotation.commit` (mutation)
- `keys.rotation.reseal` (mutation)
- `keys.setup` (mutation)

### `links`

- `links.get` (query)
- `links.set` (mutation)

### `machines`

- `machines.advertisedCli` (query)
- `machines.catalogs` (query)
- `machines.grantKey` (mutation)
- `machines.issue` (mutation)
- `machines.list` (query)
- `machines.rejectKey` (mutation)
- `machines.revoke` (mutation)

### `passkeys`

- `passkeys.list` (query)
- `passkeys.register` (mutation)
- `passkeys.registerOptions` (mutation)
- `passkeys.remove` (mutation)
- `passkeys.rename` (mutation)

### `schedules`

- `schedules.list` (query)
- `schedules.remove` (mutation)
- `schedules.setPaused` (mutation)
- `schedules.update` (mutation)

### `tasks`

- `tasks.answer` (mutation)
- `tasks.applyPolish` (mutation)
- `tasks.configure` (mutation)
- `tasks.create` (mutation)
- `tasks.dismissQuestion` (mutation)
- `tasks.done` (mutation)
- `tasks.edit` (mutation)
- `tasks.fork` (mutation)
- `tasks.get` (query)
- `tasks.list` (query)
- `tasks.move` (mutation)
- `tasks.removePr` (mutation)
- `tasks.reply` (mutation)
- `tasks.rerun` (mutation)
- `tasks.send` (mutation)
- `tasks.setClosed` (mutation)
- `tasks.setNotBefore` (mutation)
- `tasks.setPriority` (mutation)
- `tasks.stop` (mutation)
- `tasks.stopWatch` (mutation)
- `tasks.takeBack` (mutation)
- `tasks.wakeNow` (mutation)

### `titleRules`

- `titleRules.get` (query)
- `titleRules.set` (mutation)

### `transcript`

- `transcript.context` (query)
- `transcript.events` (query)
- `transcript.output` (query)
- `transcript.runs` (query)

### `ui`

- `ui.version` (query)

## Shapes

Every procedure's input and output is declared by hand in `packages/shared/src/ui/wire.mts` and exported from `@agent-board/shared/ui` as `UiInputs` and `UiOutputs`, keyed by the dotted path (`UiInput<P>` and `UiOutput<P>` pick one). The file has no dependencies and no runtime code. A backend check, `apps/backend/src/trpc/uiConformance.ts`, runs inside `pnpm typecheck` and fails when the router and a declaration disagree: a declared input the router would reject, a router output that is not assignable to its declared output, a path of `UI_PROCEDURES` without a declaration, or a declaration for a path not in the list.

Conventions:

- `Envelope` is a sealed `abe1.…` string. Only the server's stored copy is opaque to it: a client seals before it sends and opens after it reads. The binding each sealed field is sealed under is named below (the `field` of the binding in `packages/shared/src/sealing.mts`; its context is built by the function named there).
- `IsoDate` is an ISO 8601 string: JSON has no dates. A date input also accepts what the server's date parser reads, but a client sends this form.
- Clear metadata stays clear by design: ids, `status`, `priority`, `model`, `effort`, lane names, machine names, flags, counters and every timestamp are never sealed, because the server routes, orders and schedules on them.
- A procedure that answers `void` has no body worth reading: the call either succeeds or fails with an error.
- Enum values come from `contract.mts`: `Status`, `Priority`, `Effort`, `NextRun`, `PrState`, `NoteKind`, `WireNoteAuthor`, `TaskCreator`, `TaskActor`.

### Sealed fields

| Field (on the wire)                                     | Binding `field`   | Context (`sealing.mts`)                                    |
| ------------------------------------------------------- | ----------------- | ---------------------------------------------------------- |
| `title`                                                 | `title`           | `titleBinding`: the task, or the schedule of an occurrence |
| `input` (a task's or a schedule's prompt, `startInput`) | `input`           | `inputBinding`: origin, creator, fork parent and agent     |
| `workdir`                                               | `workdir`         | `workdirBinding` (`workdirOpenBindings` to open)           |
| `agent`                                                 | `agent`           | `agentBinding`                                             |
| `icon`                                                  | `icon`            | `iconBinding`                                              |
| `labels`                                                | `labels`          | `labelsBinding`                                            |
| `pr` (a reported pull request)                          | `pr`              | `prBinding`: the task                                      |
| `watches`                                               | `watches`         | `watchesBinding`: the task                                 |
| a note's `body`                                         | `note.body`       | `noteBinding`: task, author, kind                          |
| a note's `preview`                                      | `note.preview`    | `noteBinding`                                              |
| a note's `questions`                                    | `note.questions`  | `noteBinding`                                              |
| a note's `answers`                                      | `note.answers`    | `noteBinding`                                              |
| a note's `suggestion`                                   | `note.suggestion` | `noteBinding`                                              |
| a machine's `dirs`                                      | `machine.dirs`    | `machineDirsBinding`: the machine                          |
| a machine's `catalog`                                   | `machine.catalog` | `machineCatalogBinding`                                    |
| a machine's `usage`                                     | `machine.usage`   | `machineUsageBinding`                                      |
| a machine's `feeds`                                     | `machine.feeds`   | `machineFeedsBinding`                                      |
| a machine's key `record`                                | `machine.key`     | `machineKeyRecordBinding`: the machine                     |
| shared agents `document`                                | `agents.shared`   | `agents:v<version>`                                        |
| link rules `document`                                   | `links`           | `links:v<version>`                                         |
| title rules `document`                                  | `titles`          | `titles:v<version>`                                        |
| a transcript event's `data`, a run context's `data`     | `tr.data`         | `transcriptBinding`: task, run, seq                        |
| a transcript event's output                             | `tr.output`       | `transcriptBinding`                                        |

A note by the author `server` is the one exception: its `body` is plain text from the fixed list in `events.mts`. The key slots' `wrapped` values are wrapped data keys (`abw1.…`), not envelopes.

Types named below are exported by `@agent-board/shared/ui` and defined in `wire.mts`.

### Top level and `ui`

| Procedure    | Input | Output                                                            |
| ------------ | ----- | ----------------------------------------------------------------- |
| `me`         | none  | `{ username: string; keyId: string \| null }`                     |
| `revision`   | none  | `string \| null`: the commit the server was built from            |
| `ui.version` | none  | `{ api: number; minClient: number; features: UiServerFeature[] }` |

### `tasks`

`UiTask` holds the clear columns of a task plus its sealed `title`, `input`, `workdir`, `agent`, `icon`, `labels`, `pr`, `prs[].pr` and `watches`. Its optional fields are absent, not null, when the server has nothing to say: `agent`, `icon`, `labels`, `prs`, `promptPrState`, `watches`, `watchStops`, `movedBy`, `run`, `held`, `forkOf`, `stopRequested`, `noteCount`. `UiTaskListItem` is a `UiTask` with `lastNote` (clear `createdAt`, sealed `preview`, `author`, `kind`) and `context` (the newest `UiRunContext` of a running task, or null).

| Procedure               | Input                                                                                                                                                                                                                   | Output                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `tasks.list`            | `{ closed?: boolean }` or none                                                                                                                                                                                          | `UiTaskListItem[]`                                             |
| `tasks.get`             | `{ id }`                                                                                                                                                                                                                | `UiTaskDetail`: task, thread, follow-ups, parent               |
| `tasks.create`          | `UiTaskCreate`: sealed `title`, `input`, and optional `place`, `agent`, `icon`, `labels`; `when` is `now`, `backlog`, `hold`, `{ at }` or a repeat (`every`, `cron` or `after`, with `times`, `until`, `maxConcurrent`) | `UiTask`, or null when a repeat created a schedule and no task |
| `tasks.fork`            | `{ id, parentId, title, input, workdir, agent? }` (all but the ids sealed)                                                                                                                                              | `UiTask`                                                       |
| `tasks.answer`          | `{ id, questionNoteId, answers, message }`: `answers` sealed as `note.answers`, `message` a `UiNoteInput`                                                                                                               | `UiTask`                                                       |
| `tasks.dismissQuestion` | `{ id, questionNoteId }`                                                                                                                                                                                                | `UiTask`                                                       |
| `tasks.reply`           | `{ id, message, resume }`                                                                                                                                                                                               | `UiTask`                                                       |
| `tasks.send`            | `{ id, message }`                                                                                                                                                                                                       | `UiTask`                                                       |
| `tasks.stop`            | `{ id, message? }`                                                                                                                                                                                                      | `UiTask`                                                       |
| `tasks.applyPolish`     | `{ id, polishId, title, input, previous }`: `previous` is the old text as a `UiNoteInput`                                                                                                                               | `UiTask`                                                       |
| `tasks.edit`            | `{ id, title, input, previous }`                                                                                                                                                                                        | `UiTask`                                                       |
| `tasks.done`            | `{ id }`                                                                                                                                                                                                                | `UiTask`                                                       |
| `tasks.rerun`           | `{ id }`                                                                                                                                                                                                                | `UiTask`                                                       |
| `tasks.setPriority`     | `{ id, priority }`                                                                                                                                                                                                      | `UiTask`                                                       |
| `tasks.configure`       | `UiTaskConfigure`: at least one of `priority`, `model`, `effort`, `lane`, `autoDone`, `icon`, `labels`, `place`, `title`                                                                                                | `UiTask`                                                       |
| `tasks.setNotBefore`    | `{ id, notBefore: IsoDate \| null }`                                                                                                                                                                                    | `UiTask`                                                       |
| `tasks.wakeNow`         | `{ id }`                                                                                                                                                                                                                | `UiTask`                                                       |
| `tasks.takeBack`        | `{ id }`                                                                                                                                                                                                                | `UiTask`                                                       |
| `tasks.removePr`        | `{ id, prId }`                                                                                                                                                                                                          | `UiTask`                                                       |
| `tasks.stopWatch`       | `{ id, watchId }`                                                                                                                                                                                                       | `UiTask`                                                       |
| `tasks.setClosed`       | `{ id, closed }`                                                                                                                                                                                                        | `UiTask`                                                       |
| `tasks.move`            | `{ id, status, beforeId?, afterId?, startInput? }`: `startInput` is the prompt sealed again as the user's when an agent's proposal moves into Todo                                                                      | `UiTask`                                                       |

`UiNoteInput` is `{ body, preview? }`, sealed as `note.body` and `note.preview` under the note's task, author and kind. A `UiThreadNote` carries `id`, `createdAt`, `author`, `kind`, `by`, the sealed `body`, `preview`, and optional `questions`, `answers`, `suggestion`, `questionNoteId`, `pending`, `queued`, `deliveredAt`.

### `schedules`

`UiSchedule` carries the sealed `title`, `input`, `workdir` and optional `agent`, `icon`, `labels`, and the clear rule and state (`everyMs`, `cron`, `moreCrons`, `timezone`, `after`, `maxConcurrent`, `anchorAt`, `nextRunAt`, `remaining`, `until`, `paused`, `ended`, `occurrenceTaskId`).

| Procedure             | Input                                                                                                               | Output                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `schedules.list`      | none                                                                                                                | `UiSchedule[]`                                         |
| `schedules.setPaused` | `{ id, paused }`                                                                                                    | `UiSchedule`                                           |
| `schedules.update`    | `UiScheduleUpdate`: everything the user sets, with sealed `title`, `input`, optional `agent`, and a `place` or null | `{ schedule: UiSchedule; pending: UiScheduleOutcome }` |
| `schedules.remove`    | `{ id }`                                                                                                            | none                                                   |

### `transcript`

| Procedure            | Input                  | Output                                                                                                   |
| -------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `transcript.runs`    | `{ id }`               | `UiTranscriptRun[]`, newest first                                                                        |
| `transcript.events`  | `{ runId, afterSeq? }` | `UiTranscriptEvent[]` after `afterSeq`: clear `seq`, `at`, `kind`, `parent`, `outputSize`, sealed `data` |
| `transcript.context` | `{ id }`               | `UiRunContext` or null: clear `at`, `runId`, `seq`, sealed `data`                                        |
| `transcript.output`  | `{ runId, seq }`       | the sealed output (`tr.output`) or null                                                                  |

### `machines` and `feeds`

| Procedure                | Input                                                             | Output                                                                                                |
| ------------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `machines.list`          | none                                                              | `UiMachine[]`: clear name, timestamps, `clientVersion`, `clientStatus`; sealed `dirs`, `usage`; `key` |
| `machines.catalogs`      | none                                                              | `UiMachineCatalog[]`: sealed `catalog`                                                                |
| `machines.advertisedCli` | none                                                              | `string \| null`: the newest CLI release the server knows of                                          |
| `machines.issue`         | `{ name }`                                                        | `{ token }`: shown once                                                                               |
| `machines.revoke`        | `{ name }`                                                        | none                                                                                                  |
| `machines.grantKey`      | `{ name, publicKey, grant, record, keyId }`                       | none                                                                                                  |
| `machines.rejectKey`     | `{ name, publicKey }`                                             | none                                                                                                  |
| `feeds.list`             | none                                                              | `UiMachineFeeds[]`: sealed `feeds`, clear `feedRequests`                                              |
| `feeds.request`          | `{ machine, action, id }`: `action` is `pause`, `resume` or `run` | none                                                                                                  |

**A machine's key.** `UiMachine.key` is `null` until the machine asks for a key, and absent on a server without `machines.key-grant`. Otherwise it is `{ state, publicKey, requestedAt, record }`:

- `state` is `pending` (waiting for the user), `granted` or `rejected`.
- `publicKey` is the `abq1.` value the machine sent. The server cannot vouch for it, so a client computes the fingerprint itself (`machineKeyFingerprint`) and shows that, never a value from the server.
- `record` is the sealed record of the public key the user approved (`machine.key`, plaintext `{"publicKey"}`), or `null` before any approval. A client that re-wraps the data key for a machine uses the key inside this record, never the clear `publicKey`.
- `machines.grantKey` stores `grant` (an `abg1.` value from `wrapForMachine`) and `record` for the request that still holds `publicKey`, and only when `keyId` is the board's key id, else `PRECONDITION_FAILED` (see Data-key rotation). It is CONFLICT when the request changed meanwhile, was refused, or was cleared by a revocation. Approving again replaces the grant and the record.
- `machines.rejectKey` refuses a pending request for `publicKey`. Refusing a request that is already refused changes nothing; any other state is CONFLICT.
- Revoking a machine or issuing it a new token deletes its request, grant and record.

### `agents`, `links` and `titleRules`

| Procedure        | Input                                                                                          | Output                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `agents.shared`  | none                                                                                           | `{ document, version, pushedAt }` or null; read only            |
| `links.get`      | none                                                                                           | `UiSealedDocument` (`document`, `version`, `updatedAt`) or null |
| `links.set`      | `UiDocumentSave`: `{ document, version, expectedVersion }`, `version` is `expectedVersion + 1` | none; CONFLICT when another save came first                     |
| `titleRules.get` | none                                                                                           | `UiSealedDocument` or null                                      |
| `titleRules.set` | `UiDocumentSave`                                                                               | none; CONFLICT as above                                         |

### `keys`

| Procedure           | Input                                                                                                                                     | Output                                                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keys.get`          | none                                                                                                                                      | `{ keyId, slots, previousKeyId, index, rotation }` or null before setup; a slot is passphrase (`kdf`, `m`, `t`, `p`, `salt`, `wrapped`) or recovery (`wrapped`); the rest is under Data-key rotation |
| `keys.setup`        | `{ keyId, slots, index? }`: 16 lower-case hex characters, one to four slots with a passphrase slot; `index` is a sealed `key.index` value | none                                                                                                                                                                                                 |
| `keys.replaceSlots` | `{ keyId, slots }`                                                                                                                        | none                                                                                                                                                                                                 |

**Data-key rotation** (`keys.rotation`). A browser rotates the board's data key: it makes a new key, re-seals every sealed column under it, and the server swaps the key, slots and machine grants in one transaction. The cryptography is the browser's; the server keeps the state and checks that every value written is an envelope of its field. The reference flow is `@agent-board/shared/ui` (`keyRotation`).

- **What `keys.get` adds.** `previousKeyId` is the key id before the last rotation, `null` on a board that never rotated: a browser that holds exactly that key knows the key was rotated and unlocks with the new passphrase instead of offering a new setup. `index` is the sealed seed of the blind-index key (`key.index`, plaintext the base64url of 32 bytes), `null` before the first rotation; a browser opens it with the keys it unlocked and derives its blind-index key from it (`deriveKeys` with `indexSeed`), the way a machine does. `rotation` is `null`, or `{ newKeyId, startedAt, slots, done, cursor }` while one is open: `slots` are the passphrase and recovery slots of the new key, `done` the tables fully re-sealed, and `cursor` is `{ table, after }`, the export cursor to resume the table being re-sealed from, or `null` between tables. The sealed index of the open rotation is not shown. A server without `keys.rotation` sends none of the three, and a reader treats them as `null`.
- **`keys.rotation.begin`** takes `{ keyId, newKeyId, slots, index }`. `keyId` must be the board's key id and `newKeyId` another one, 16 lower-case hex characters. `slots` are the new passphrase and recovery slots, wrapped under the new data key; `index` is the seed sealed under the new keys. It stores them as an open rotation and changes nothing else. CONFLICT when encryption is not set up, when a rotation is already open, when `keyId` is not the board's, and when a task is `running`; that last message names up to ten task ids (`Tasks are still running: a, b. Wait for them to finish, then rotate.`). BAD_REQUEST when `newKeyId` equals `keyId`.
- **`keys.rotation.reseal`** takes `{ newKeyId, table, rows, cursor }`: up to 1000 rows of `task`, `schedule`, `note`, `task_pr`, `machine`, `shared_agents`, `link_rules`, `title_rules` or `transcript_event` (`transcript_run` holds no sealed column). A row is its primary key (`id`; `name` for a machine; `version` for the three documents; `runId` and `seq` for an event) and the sealed columns to replace, under the property names of an export row, each an envelope of its field and a column of that table. It updates by primary key and never inserts. The answer is `{ updated, skipped }`: a row that no longer exists, or that names no sealed column, is skipped. The whole batch is BAD_REQUEST, and nothing is written, when any row has plain text, an unknown column or a bad key. Blind-index columns cannot be sent, so they are never touched. `cursor` is the export cursor of the page after this batch, stored with it; `null` says the table is done and adds it to `done`. A batch for a table already done is written and changes no state, and the same batch twice writes the same values. CONFLICT without an open rotation or for another `newKeyId`. A note by the server has a plain body and no sealed column: leave it out. A machine's `keyRecord` is a sealed column here.
- **`keys.rotation.commit`** takes `{ newKeyId, grants: [{ name, publicKey, grant }] }`, at most 1000 grants, each a `grant` from `wrapForMachine` for the new key and the machine's approved public key. It needs every table in `done` (CONFLICT naming the ones missing). In one transaction it sets the board's key id, slots and index to the open rotation's, keeps the old key id as `previousKeyId`, and clears the rotation. A machine that is `granted` and has a grant here for its current public key gets that grant; one that has none, or whose public key changed, goes back to `pending`. Any other machine that still held a grant for the old key loses it. A grant for a machine that is not granted is ignored. It then ends the machine streams of the user.
- **`keys.rotation.abort`** takes `{ newKeyId }` and closes the rotation, only while no batch was written: CONFLICT once `done` or `cursor` is set, because rows are then under the new key and the rotation can only be finished.
- **While a rotation is open** every mutation except `keys.rotation.*`, `auth.*`, `passkeys.*` and `account.delete` is refused with `PRECONDITION_FAILED` and the message `board key rotation in progress` (`KEY_ROTATION_REFUSAL`), and queries stay open: `account.export` is how a browser reads what it re-seals. A UI tells this refusal from the too-old one by its message, since `data.upgrade` is absent. Machines are refused too, see the [machine API](machine-api.md#after-a-rotation). The board's slots cannot change meanwhile, so `keys.replaceSlots` is refused as well.
- **`machines.grantKey`** answers `PRECONDITION_FAILED` and `The board’s key changed. Unlock again, then approve.` when `keyId` is not the board's key id, which a rotation can cause; a request that changed, or a machine that never asked, is still CONFLICT. A UI shows the first as a changed key and the second as a changed request.
- **`keys.setup`** takes the optional `index`: a board an import brings in from one that rotated stores the seed with the slots.
- The feature is `keys.rotation` in `ui.version`.

### `account`

| Procedure         | Input                                                         | Output                                                                                    |
| ----------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `account.summary` | none                                                          | `UiAccountSummary`: a count per table and `running`                                       |
| `account.export`  | `{ table: UiAccountTable, cursor?: string \| null }`          | `{ next: string \| null; rows: Record<string, unknown>[] }`: rows as stored, still sealed |
| `account.import`  | `{ keyId, table, rows: unknown[] }`, at most 1000 rows        | `{ inserted, existing, invalid, orphaned }`                                               |
| `account.delete`  | `{ username }`: the signed-in name, typed as the confirmation | none                                                                                      |

### `auth` and `passkeys`

The `auth.*` procedures are public. A successful sign-in answers `{ ok: true }` and sets the session cookie: the token is in no body. The WebAuthn option and response shapes (`UiPasskeyRequestOptions`, `UiPasskeyCreationOptions`, `UiAuthenticationResponse`, `UiRegistrationResponse`) follow the browser's JSON form of the standard types, with enumerations as plain strings.

| Procedure                    | Input                                               | Output                                                                                                      |
| ---------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `auth.config`                | none                                                | `{ login: false }` or `{ login: true, passkeys, signup, oidc: { label } \| null, saml: { label } \| null }` |
| `auth.logout`                | none                                                | none                                                                                                        |
| `auth.oidc.start`            | `{ challenge }`                                     | `{ url }`                                                                                                   |
| `auth.oidc.finish`           | `{ code, state, verifier, iss? }`                   | `{ ok: true }`                                                                                              |
| `auth.handoff.start`         | `{ challenge }`                                     | `{ flow, code }`                                                                                            |
| `auth.handoff.describe`      | `{ flow }`: needs a session                         | `{ code }`                                                                                                  |
| `auth.handoff.approve`       | `{ flow }`: needs a session                         | `{ ok: true }`                                                                                              |
| `auth.handoff.finish`        | `{ flow, verifier }`                                | `{ status: 'pending' }` or `{ status: 'signed-in' }`: the session cookie is set on `signed-in`              |
| `auth.saml.start`            | `{ challenge }`                                     | `{ url }`                                                                                                   |
| `auth.saml.finish`           | `{ flow, verifier }`                                | `{ ok: true }`                                                                                              |
| `auth.passkey.loginOptions`  | none                                                | `{ options: UiPasskeyRequestOptions, flow }`                                                                |
| `auth.passkey.login`         | `{ flow, response: UiAuthenticationResponse }`      | `{ ok: true }`                                                                                              |
| `auth.passkey.signupOptions` | `{ username, signupToken }`                         | `{ options: UiPasskeyCreationOptions, flow }`                                                               |
| `auth.passkey.signup`        | `{ flow, response: UiRegistrationResponse, name? }` | `{ ok: true }`                                                                                              |
| `passkeys.list`              | none                                                | `UiPasskey[]`: `id`, `name`, `createdAt`, `lastUsedAt`                                                      |
| `passkeys.registerOptions`   | none                                                | `{ options: UiPasskeyCreationOptions, flow }`                                                               |
| `passkeys.register`          | `{ flow, response: UiRegistrationResponse, name }`  | none                                                                                                        |
| `passkeys.rename`            | `{ id, name }`                                      | none                                                                                                        |
| `passkeys.remove`            | `{ id }`                                            | none                                                                                                        |
