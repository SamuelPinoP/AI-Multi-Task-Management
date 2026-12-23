# Private AWS S3 project-chat storage

## Application configuration

For hybrid production routing, set `PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER=vercel-blob` and `PROJECT_CHAT_VIDEO_STORAGE_PROVIDER=aws-s3`. Set either target to `local` for local testing. Validated video extensions use the video target; all other allowed files use the default target, and each upload is sent to exactly one provider. `PROJECT_CHAT_STORAGE_PROVIDER` is a deprecated fallback: an explicit category variable wins, otherwise the legacy value applies, the video target then falls back to the resolved default, and finally local is the development default.

When either target is S3, also set `AWS_REGION` and `AWS_S3_BUCKET_NAME`. `PROJECT_CHAT_S3_PREFIX` defaults to `project-chat`, and `AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS` defaults to 600 (allowed range: 60-3600). `AWS_S3_ENDPOINT` and `AWS_S3_FORCE_PATH_STYLE` are only for a compatible custom endpoint. Vercel credentials are required only when a target uses `vercel-blob`; local/local requires neither cloud provider.

On AWS, prefer an IAM role and omit static credentials so the SDK default credential chain is used. On Vercel, add `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` as encrypted server-side Environment Variables for the appropriate environments; never prefix them with `NEXT_PUBLIC_`, paste them into source control, or expose them to the browser. Redeploy after changing environment variables.

S3 video uploads remain private and use collision-resistant keys under `project-chat/` (or the configured prefix). The application authorizes the user and project, creates a short-lived pending upload row, returns a presigned S3 PUT URL to the browser, and records the attachment only after confirming the object with `HeadObject`. That URL has to work only when the upload starts: S3 checks its expiration [when the request arrives](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), and R2 authenticates a request [before it writes the object](https://developers.cloudflare.com/r2/how-r2-works/), so a slow upload may go on after it. The message can come up to an hour after its URLs were issued (`CHAT_UPLOAD_KEEP_SECONDS` in `src/lib/project-chat-quota.ts`), from the website and the Android app alike. When it can't be sent, its uploads stay, and on the website its next try brings them along instead of uploading the files again. The website's answer names the uploads it can't use any more (`unusableUploadIds`), and the page uploads those files again. Downloads are authorized by the application before it returns a short-lived presigned GET redirect. The S3 client adds only the checksums an operation requires (`requestChecksumCalculation` and `responseChecksumValidation` are `WHEN_REQUIRED`). With the SDK defaults, a presigned PUT URL would carry a CRC32 of the still-empty body (`x-amz-checksum-crc32=AAAAAA==`), and storage could reject the real file as a checksum mismatch. Deletion accepts only database-loaded keys inside that prefix. The application does not need `ListBucket`, public ACLs, CloudFront, Lambda, or any other AWS service.

## Storage cap

Some S3-compatible providers, such as Cloudflare R2, have no spending cap, so the application limits what it stores with `aws-s3` itself:

- `PROJECT_CHAT_S3_QUOTA_BYTES` caps all users together (default 8 GB, under R2's 10 GB free tier). Files on notes and tasks count while they wait in the bucket (#743).
- `PROJECT_CHAT_USER_QUOTA_BYTES` caps each user (default 500 MB): their chat files, and apart from those, their files waiting in the bucket.
- `PROJECT_CHAT_GUEST_UPLOADS_ENABLED` must be `"true"` for guest users to upload anything (default `"false"`).

Usage is the sum of `fileSize` for saved `AWS_S3` attachments plus every pending direct upload row. The check runs before an upload URL is issued and before a multipart request stores files, and refuses with HTTP 413 when the new files would pass either limit. Upload URLs are issued under a Postgres advisory lock, so parallel requests can't each claim the same free space. Each presigned PUT signs `content-length`, so the browser can only upload the number of bytes that were counted.

Pending upload rows expire an hour after their URL was issued. They keep counting after that, because the browser may already have put the object, or still be sending it. One hour after expiry, the next upload request deletes the object and then the row. If the delete fails, the row stays and keeps counting until a later request removes it.

## Attached files on their way

Files on notes and tasks (#743) only pass through the bucket, under `waiting-files/`, on their way to people's devices; the README's "Attachments" describes the system. They use the same bucket, credentials, CORS rules and link lifetime as above, and each is stored as plain bytes (`application/octet-stream`) under its attachment's ID. AI Multi deletes each one once every device has it, or after 7 days.

A lifecycle rule on the bucket does the same without AI Multi, in case a bug ever leaves a file behind. Add it once. In Cloudflare's dashboard, open R2, the bucket, **Settings**, then **Object lifecycle rules**: a rule for the prefix `waiting-files/` that deletes objects 7 days after they're uploaded. Or from a terminal:

```bash
npx wrangler r2 bucket lifecycle add YOUR_BUCKET_NAME waiting-files waiting-files/ --expire-days 7
```

The prefix matters: a rule for the whole bucket would also delete chat files, backups and calendar feeds.

## Existing attachment migration

The provider-identity migration backfills historical attachments from the metadata contract that existed before S3 support: `/uploads/project-chat/...` URLs are local and HTTP(S) URLs are Vercel Blob. Their existing `fileName` becomes the stable `storageKey`. Historical rows are never assigned to AWS. The migration deliberately aborts on any other URL or empty key rather than guessing.

Before deployment, audit production with:

```sql
SELECT "id", "fileName", "url"
FROM "ProjectCommentAttachment"
WHERE "fileName" = ''
   OR ("url" NOT LIKE '/uploads/project-chat/%' AND "url" !~ '^https?://');
```

Resolve every returned row before `prisma migrate deploy`. Retain the legacy `fileName` and `url` columns for API compatibility, but new reads and deletions use required `storageProvider` plus `storageKey`. A future migration may remove `url` only after clients no longer depend on that response field.

Application comment and project deletion clean remote objects before deleting database metadata. A remote failure retains metadata so cleanup can be retried. If remote cleanup succeeds but the subsequent database deletion fails, the row can temporarily reference a missing object; investigate the structured server error and retry the database operation.

## Manual AWS setup

Do these steps manually; the repository does not create or deploy AWS resources.

1. Create one general-purpose S3 bucket in the region used by the application. Use a unique bucket name.
2. Enable **Block all public access**, keep Object Ownership set to **Bucket owner enforced** (ACLs disabled), and enable default encryption (SSE-S3 is the simplest no-extra-key-cost choice).
3. Add CORS for the exact browser origins that will upload videos. Keep origins narrow; do not use `"*"` with authenticated app uploads. Include localhost only for a local live AWS test:

```json
[
  {
    "AllowedOrigins": [
      "https://YOUR_VERCEL_APP.vercel.app",
      "http://localhost:3000"
    ],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 300
  }
]
```

4. Add the lifecycle rule for `waiting-files/` ([above](#attached-files-on-their-way)), and no other expiration rule: chat files are kept until someone deletes them. Direct uploads that complete in S3 but are never attached to a comment are deleted by the application about two hours after their upload URL was issued (see Storage cap).
5. Create an IAM role/user dedicated to this application. Replace both placeholders below and attach only this object policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AttachmentObjectsOnly",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": [
        "arn:aws:s3:::YOUR_BUCKET_NAME/YOUR_PROJECT_CHAT_PREFIX/*",
        "arn:aws:s3:::YOUR_BUCKET_NAME/waiting-files/*"
      ]
    }
  ]
}
```

No bucket listing permission is required. Keep the bucket policy private and restrict credentials to the deployment that needs them.

6. Configure the environment values from `.env.example`. For local testing, use a non-production bucket and narrowly scoped temporary credentials, run `npm run dev`, upload/download/delete a disposable attachment, then remove it. Automated storage tests use mocks: `npm run test:storage` does **not** verify live AWS access. To check the live bucket without a browser, run `npm run verify:storage`. It uses the app's storage code to upload two tiny objects through presigned URLs and checks that the wrong size is refused. It also reads one object back, checks CORS for `APP_BASE_URL`, and deletes both objects. It prints only HTTP statuses, never keys or URLs. To keep production keys out of `.env`, put the storage variables in a separate ignored file such as `.env.r2` and run:

```bash
DOTENV_CONFIG_PATH=.env.r2 npm run verify:storage
```

In PowerShell, set `$env:DOTENV_CONFIG_PATH=".env.r2"` first.
7. Before production, run `npm run validate:deploy-env`, `npm run test:storage`, `npm run lint`, `npm run typecheck`, and `npm run build`.

## Security notes

- Treat filenames and MIME headers as untrusted. The shared policy allows the application's existing document, image, video, archive, and text extensions, sanitizes stored names, and enforces 10 MB ordinary-file and 100 MB video limits.
- Presigned URLs are bearer credentials until expiration. Do not log or share them. A user can still download and copy a file while authorized.
- Direct upload rows are scoped to the authenticated user and project, expire after an hour, and are consumed when the comment is created. Of two comments that bring the same upload at once, the second is refused, so they never share a file.
- Rotate static keys, use a dedicated IAM principal, and prefer short-lived role credentials where the host supports them.
- Keep versioning off unless recovery requirements justify its retained-version costs. If enabled, add an intentional noncurrent-version lifecycle policy.

## Cost controls (preferred $0; maximum $20/month)

S3 bills for stored GB-month, PUT/GET/DELETE request classes (DELETE is generally free), and some data transfer. Pricing varies by region and can change, so review the official S3 pricing page and AWS Pricing Calculator for the chosen region. Do not assume Free Tier eligibility: account age, offer terms, region, and usage determine eligibility.

The automated tests are designed to cost $0 because they mock AWS and never contact S3. The live verification upload is not guaranteed to be free: S3 can bill for storage, PUT/HEAD/GET requests, and client download egress. This implementation uploads and downloads directly between the browser and S3 after authorization, avoiding a second application-server transfer. Cross-region access can still cost more; keep the bucket near expected users/deployment when practical.

In AWS Billing, create an AWS Budget with actual and forecast email alerts at **$1**, **$5**, and **$15**. Also enable billing preferences/notifications and review Cost Explorer regularly. A budget alert only notifies - it does **not** automatically stop requests or cap charges. Avoid repeated downloads, verbose data-event logging, replication, Transfer Acceleration, unnecessary cross-region traffic, and unbounded object/version retention. Use lifecycle expiration only when it agrees with the application's retention requirements.

## Safe removal

1. Switch the application to another provider and deploy that configuration. Existing S3 attachment metadata is provider-dependent, so migrate or accept loss of access before switching.
2. Confirm retention/legal requirements, then manually empty current objects and any versions/delete markers under the project-chat prefix.
3. Remove the IAM policy/principal or role binding and delete Vercel/local credential variables.
4. Delete the bucket after it is empty, then remove related budget alerts if they are no longer useful. Check the next bill/Cost Explorer because final metered usage can appear later.
