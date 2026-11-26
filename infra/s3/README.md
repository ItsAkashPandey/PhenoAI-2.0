# Station image archive on S3

The tower images live in the `phenocam-web-images` bucket (eu-north-1) and are
served through CloudFront at `https://d3cguotzvomgs5.cloudfront.net`. CloudFront
already answers browser requests with `Access-Control-Allow-Origin: *`, so the
Studio streams frames straight from it and nothing needs to be public on the
bucket itself.

The site only needs a list of what is in the bucket. That list is the set of
JSON files in `public/data/archive/`, built by `tools/build_archive_index.py`
from `s3api list-objects-v2`. It never downloads an image.

## Prefixes the index reads

| Prefix | Camera id in the site |
|---|---|
| `aws-data-kvk1/` | `kvk-p1` |
| `aws-data-kvk2/` | `kvk-p2` |
| `aws-data-almora/` | `almora` |
| `aws-data-iitr/` | `iitr` |
| `aws-data-canada/` | `simoncouche` |

`aws-data-kvk/` is an older copy of camera 1 and is skipped. Add a row to
`CAMERAS` in the script when a new camera starts uploading.

## Read-only access for the index job

Use a dedicated IAM user (or an IAM Identity Center role) rather than the root
account. It needs list access and nothing else:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListArchive",
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::phenocam-web-images"
    }
  ]
}
```

1. IAM → Users → Create user `phenoai-archive-index`, no console access.
2. Attach the policy above as an inline policy.
3. Security credentials → Create access key → "Application running outside AWS".
4. In the GitHub repository: Settings → Secrets and variables → Actions, add
   `ARCHIVE_AWS_ACCESS_KEY_ID` and `ARCHIVE_AWS_SECRET_ACCESS_KEY`.

The `Refresh network data` workflow then rebuilds the index every morning and
redeploys the site, so frames that arrived overnight show up in the Studio.

To run it locally instead, with a profile that has the same permission:

```bash
AWS_PROFILE=phenoai-archive-index python tools/build_archive_index.py
```

## Bandwidth

Each Studio run that streams frames pulls them through CloudFront. One frame a
day at full size is roughly 0.7–1.3 MB, so a year is around 300–450 MB. The
Files step shows the estimate before anything is fetched.
