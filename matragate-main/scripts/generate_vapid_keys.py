#!/usr/bin/env python3
"""Generate a VAPID key pair for reminder push notifications (REQ-16).

Prints two values. Neither is written to disk and neither belongs in git:
  - the PUBLIC key goes in the PWA build as VITE_VAPID_PUBLIC_KEY
  - the PRIVATE key goes in SSM Parameter Store as a SecureString:

    aws ssm put-parameter --region ap-south-1 --type SecureString \\
      --name /matragate/prod/vapid-private-key --value '<PRIVATE KEY>'
"""

from __future__ import annotations

import base64

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def main() -> None:
    key = ec.generate_private_key(ec.SECP256R1())
    private_raw = key.private_numbers().private_value.to_bytes(32, "big")
    public_raw = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    print(f"VITE_VAPID_PUBLIC_KEY={_b64url(public_raw)}")
    print(f"VAPID private key (SSM SecureString only): {_b64url(private_raw)}")


if __name__ == "__main__":
    main()
