# ADR 0057 — A Store for Files

**Status:** Accepted
**Date:** 2027-01-02

Built by #910. What uses it: the files of an equipment record (#911, ADR 0056 § *Files of a record*), also on their page (#897). The owner's decisions of 2027-01-01 and
2027-01-02 are recorded in #910.

## Context

People want to keep pictures, manuals and receipts with their records. The only files OSO kept so far are those of feedback
reports, as bytes in the database (ADR 0042): few, small and for the operator. Files of a workshop are many and large. In
the database they would make every copy and every restore of it larger, so the owner decided: **never in the database**.

## Decision

### 1. Two kinds of store behind one interface, off until it is set up

An installation keeps files in a **directory** or in any **S3-compatible storage**, or, as by default, not at all
(`src/server/files/fileStoreSetting.ts`). Without a store nothing is offered and everything else is as before. A wrong or
half-made setting counts as none: the app runs on, and a warning in the log names the setting, never its value.

Everything that touches a store goes through `FileStore` (`fileStore.ts`): put, get, remove, list. Of the S3 interface only
the common ground is used: one request for each object, the bucket in the path, no checksums beyond the signature. No
provider's own features.

**The S3 client is `@aws-sdk/client-s3`.** It is large, so it is loaded only where that store is set up. The small ones were
looked at: `aws4fetch` has had no release since 2024, `s3mini` has one maintainer, `minio` brings many packages of its own.
Signing requests ourselves would be little code, but the corner cases (retries, clock, encodings, errors in an answer that says
200) are the library's whole worth.

**Files go through the app**, both ways, in one request each. Rights are asked for each time, hidden data never reaches the
store, and a storage that only the app can reach is enough. Links signed for the browser would be faster for very large
files and are left out for these reasons; the interface leaves room for them.

### 2. Two records, so that nothing is lost or left

- `StoredFile` is the file as its workspace sees it: name, size, type, who added it and when. It belongs to the workspace like
  any other row (ADR 0047) and **exists only once its content is in the store**.
- `StoredObject` is one object in the store: its name, which store, what it is (the content, or one of two smaller versions of a
  picture), its size, and the file it belongs to. It is **written before the object and removed after it**.

An object's name is random, is written once and never again, and says nothing of the file. It begins with an identifier of the
installation (`InstanceSettings.fileStoreId`), so two installations in one storage never touch each other's objects.

**An object whose record names no file is to go**, once its lease has ended. An upload has a lease of a day. A file's objects
have none, and the reference to the file is `ON DELETE SET NULL`: whatever deletes the file, in the app, with its
workspace, or by a cascade of the release before this one, leaves its objects marked for removal in the same
transaction. There is no second step a stopped process could miss.

`StoredObject` has no row-level security. It names no workspace, and the clean-up below must see every row: one hidden from
it would look like an object without a record, and be deleted.

**Used space** is the sum of the sizes in `StoredFile`, read from an index when somebody asks. Nothing is counted up or down,
so nothing can drift. It is what people added: smaller versions are not counted, but their sizes are recorded. There is no limit
for a workspace.

### 3. An upload waits in a temporary file

It is read once, as it comes, into a file in the system's temporary directory that has no name any more, and from there into
the store. So it is never whole in memory; its size and kind are known, and that it did not break off, before the store sees
any of it; and a process that stops leaves nothing. A size announced over the limit is refused before anything is read, and one
that turns out too large at the first byte over. **At most four uploads at once in a process**; the others wait. That
bounds the temporary directory to four times the largest file (ADR 0046 § 5: per process, because it guards the process's own
resources).

The largest file is a setting, 25 MB unless set.

### 4. Hidden data goes before the store has the picture

What a file is, is told from its content by the rules of ADR 0042: PNG, JPEG, WebP and GIF are shown, everything else, SVG,
HTML and PDF included, is only ever downloaded. **HEIC is refused** with a request to save it as JPEG (the owner): browsers
do not show it, and it cannot be cleaned of hidden data here.

**Every picture loses its hidden data at once** (`pictureContent.ts`): place, camera, author, comments, previews, and anything behind
the end of the picture, where phones put a second one or a film. The picture is not decoded or compressed again, so it is as
sharp as before. Its file is read as the list of pieces it consists of, and only the kinds that are known to be needed to show
it are kept; **what is not known goes**. Two things are kept of what describes the picture: its colour profile, and the way
round it is shown, which is written anew and alone. A picture whose pieces do not add up is refused as damaged.

A list of what to take out would be shorter, and wrong as soon as a camera invents a new piece. Writing the picture anew
would lose quality and need the memory for the whole picture in the web process.

### 5. Smaller versions, made once by the worker

A page shows a picture at 1600 pixels and a list at 320. The worker makes both as WebP with `sharp`, which Next.js already brings,
right after the upload. Until then the picture is *in preparation*, and **no version of it is given out**; neither is one that
could not be read. Of an animation, the smaller versions show the first picture.

- **At most 50 megapixels** (8192 × 6144), told from the header before anything is decoded. The memory to decode depends on the
  pixels and on how the file is written: measured for the whole worker at that size, 93 MB for a plain JPEG and up to 385 MB for a
  progressive JPEG, an interlaced PNG or an animated GIF.
- **One picture at a time** in a worker.
- A job is queued after the upload, and every five minutes the worker looks for pictures that wait without one. A
  picture that takes the worker down is tried five times; a store that is away does not count as a try.

### 6. Removal and clean-up

**`file-removal`**, every ten minutes, deletes the objects whose record names no file and whose lease has ended, and then
the record. A store that is away changes nothing: they are tried again each time, and after 20 tries, about three hours,
and after each 20 more, the log has an error, `stored-files-not-deleted`, with how many they are.

**`file-clean-up`**, every night, looks for objects of this installation that have no record at all. The order in § 2 leaves
none, so it is the net under mistakes and restored copies. And it is the one job that could delete what is still wanted: after
the **database** was brought back to an earlier day, every file added since looks like that. So it takes only what is older than
a day, it deletes **nothing when there are more than 50**, and says so as an error (`file-clean-up-stopped`), and
`OSO_FILE_STORE_CLEAN_UP` is `off` to stop it or `all` to have it take any number, once somebody has looked.

### 7. What belongs together

The database and the store are backed up together by the operator. Turning the setting off deletes nothing. Moving to another
store is copying the objects under the same names; there is no tool for it. Files of feedback reports stay in the database.
Files are not searched for viruses, and the operator's guide says so.

## Consequences

- A file's rights are those of the record it belongs to, so the functions of `storedFiles.ts` take the permission to ask for, and
  a file is served only at an address under its record's.
- New packages: `@aws-sdk/client-s3`, and `sharp` by name, in the version Next.js uses.
- The web process needs room in its temporary directory, the worker memory for the largest picture.
- A store that loses an object shows a file that is *not available*; the log says `stored-object-missing`.
- The release before works with the migrated database: it knows neither table, and what it deletes is marked for removal by the
  database itself.
