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

GitHub Actions signs in to AWS with its own short-lived token (OpenID Connect), so
no access key is stored anywhere. The IAM role `phenoai-archive-list` can list the
bucket and nothing else:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListPhenocamArchive",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::phenocam-web-images"
    }
  ]
}
```

Its trust policy names the provider `token.actions.githubusercontent.com`, the
audience `sts.amazonaws.com` and the `main` branch of this repository. The
repository was created after July 2026, so the subject carries the owner and
repository ids: `repo:<owner>@<owner id>/<repo>@<repo id>:ref:refs/heads/main`.

The role's ARN is in the repository variable `ARCHIVE_AWS_ROLE` (Settings, Secrets
and variables, Actions, Variables). Without it the workflow skips the index.

The `Refresh network data` workflow rebuilds the index every morning and redeploys
the site, so frames that arrived overnight show up in the Studio.

To run it locally, with any profile that may list the bucket:

```bash
python tools/build_archive_index.py
```

## Bandwidth

Each Studio run that streams frames pulls them through CloudFront. One frame a
day at full size is roughly 0.7–1.3 MB, so a year is around 300–450 MB. The
Files step shows the estimate before anything is fetched.
