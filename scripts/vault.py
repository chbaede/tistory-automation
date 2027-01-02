#!/usr/bin/env python3
"""
스마트인포 데스크 — 대시보드 데이터 암호화/복호화 금고 (Vault)
- 알고리즘: PBKDF2-HMAC-SHA256 (200,000회) + AES-256-CBC + HMAC-SHA256 (Encrypt-then-MAC)
- 외부 파이썬 패키지 없이 Python 3 표준 라이브러리 + openssl CLI만 사용합니다.
- 브라우저 Web Crypto API(crypto.subtle)와 100% 호환됩니다.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import hmac
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
VAULT_MARKER = DATA_DIR / "vault.json"

ITERATIONS = 200_000
DOMAIN_SEP = b"sid-vault-v1"
ALG_NAME = "PBKDF2-SHA256+AES-256-CBC+HMAC-SHA256"


def derive_keys(password: str, salt: bytes, iterations: int = ITERATIONS) -> tuple[bytes, bytes]:
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, dklen=64)
    return dk[:32], dk[32:]


def is_encrypted_envelope(obj: Any) -> bool:
    return (
        isinstance(obj, dict)
        and obj.get("v") == 1
        and obj.get("alg") == ALG_NAME
        and isinstance(obj.get("ct"), str)
        and isinstance(obj.get("mac"), str)
    )


def encrypt_json_obj(obj: Any, password: str) -> dict[str, Any]:
    plaintext = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    salt = os.urandom(16)
    iv = os.urandom(16)
    enc_key, mac_key = derive_keys(password, salt, ITERATIONS)

    proc = subprocess.run(
        [
            "openssl",
            "enc",
            "-aes-256-cbc",
            "-K",
            enc_key.hex(),
            "-iv",
            iv.hex(),
            "-nosalt",
        ],
        input=plaintext,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    ciphertext = proc.stdout
    mac = hmac.new(mac_key, DOMAIN_SEP + salt + iv + ciphertext, hashlib.sha256).digest()

    return {
        "v": 1,
        "alg": ALG_NAME,
        "iter": ITERATIONS,
        "salt": base64.b64encode(salt).decode("ascii"),
        "iv": base64.b64encode(iv).decode("ascii"),
        "mac": base64.b64encode(mac).decode("ascii"),
        "ct": base64.b64encode(ciphertext).decode("ascii"),
    }


def decrypt_json_obj(envelope: dict[str, Any], password: str) -> Any:
    if not is_encrypted_envelope(envelope):
        return envelope

    iterations = int(envelope.get("iter", ITERATIONS))
    salt = base64.b64decode(envelope["salt"])
    iv = base64.b64decode(envelope["iv"])
    expected_mac = base64.b64decode(envelope["mac"])
    ciphertext = base64.b64decode(envelope["ct"])

    enc_key, mac_key = derive_keys(password, salt, iterations)
    actual_mac = hmac.new(mac_key, DOMAIN_SEP + salt + iv + ciphertext, hashlib.sha256).digest()
    if not hmac.compare_digest(actual_mac, expected_mac):
        raise ValueError("비밀번호가 올바르지 않거나 데이터가 손상되었습니다.")

    proc = subprocess.run(
        [
            "openssl",
            "enc",
            "-d",
            "-aes-256-cbc",
            "-K",
            enc_key.hex(),
            "-iv",
            iv.hex(),
            "-nosalt",
        ],
        input=ciphertext,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    return json.loads(proc.stdout.decode("utf-8"))


def _data_subdirs_files() -> list[Path]:
    files: list[Path] = []
    for sub in ("months", "runs"):
        d = DATA_DIR / sub
        if d.exists():
            files.extend(sorted(d.glob("*.json")))
    posts_dir = DATA_DIR / "posts"
    if posts_dir.exists():
        files.extend(sorted(posts_dir.rglob("*.json")))
    return files


def target_data_files() -> list[Path]:
    files: list[Path] = []
    for name in (
        "posts-manifest.json",
        "runs-manifest.json",
        "posts-index.json",
        "runs.json",
        "topics-history.json",
        "usage.json",
        "analytics.json",
    ):
        p = DATA_DIR / name
        if p.exists():
            files.append(p)
    files.extend(_data_subdirs_files())
    return files


def active_data_files(months_back: int = 2) -> list[Path]:
    """일일 Cron/통계 갱신에 필요한 활성 메타데이터 + 최근 월별 샤드만 선별합니다.
    과거 개별 글 파일(data/posts/**/*.json)과 오래된 월별 샤드는 복호화하지 않아
    매일 커밋되는 파일 수를 최소화합니다.
    """
    files: list[Path] = []
    for name in (
        "posts-manifest.json",
        "runs-manifest.json",
        "posts-index.json",
        "runs.json",
        "topics-history.json",
        "usage.json",
        "analytics.json",
    ):
        p = DATA_DIR / name
        if p.exists():
            files.append(p)

    now = dt.datetime.now(dt.timezone.utc)
    recent_ym = {now.strftime("%Y-%m")}
    prev_month_day = now.replace(day=1) - dt.timedelta(days=1)
    recent_ym.add(prev_month_day.strftime("%Y-%m"))

    for sub in ("months", "runs"):
        d = DATA_DIR / sub
        if not d.exists():
            continue
        all_shards = sorted(d.glob("*.json"), key=lambda p: p.name, reverse=True)
        picked: list[Path] = []
        seen: set[Path] = set()
        for p in all_shards[: max(1, months_back)]:
            picked.append(p)
            seen.add(p)
        for p in all_shards:
            if p.stem in recent_ym and p not in seen:
                picked.append(p)
                seen.add(p)
        files.extend(sorted(picked))
    return files


def get_password(arg_password: str | None) -> str:
    pw = arg_password or os.environ.get("DASHBOARD_PASSWORD", "")
    if not pw:
        print("오류: DASHBOARD_PASSWORD 환경변수 또는 --password 옵션이 필요합니다.", file=sys.stderr)
        sys.exit(1)
    return pw


def cmd_encrypt_all(args: argparse.Namespace) -> None:
    pw = get_password(args.password)
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    # 검증용 vault.json: 이미 동일 비밀번호로 유효하면 불필요한 Git diff 방지를 위해 유지
    marker_updated = False
    need_marker = True
    if VAULT_MARKER.exists():
        try:
            existing_marker = json.loads(VAULT_MARKER.read_text(encoding="utf-8"))
            dec_marker = decrypt_json_obj(existing_marker, pw)
            if isinstance(dec_marker, dict) and dec_marker.get("ok") is True:
                need_marker = False
        except Exception:
            need_marker = True

    if need_marker:
        marker = encrypt_json_obj({"ok": True, "app": "smartinfo-desk"}, pw)
        VAULT_MARKER.write_text(json.dumps(marker, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        marker_updated = True

    count = 0
    for path in target_data_files():
        obj = json.loads(path.read_text(encoding="utf-8"))
        if is_encrypted_envelope(obj):
            continue
        enc = encrypt_json_obj(obj, pw)
        path.write_text(json.dumps(enc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        count += 1

    suffix = " + data/vault.json" if marker_updated else ""
    print(f"✓ 암호화 완료: {count}개 데이터 파일{suffix}")


def cmd_decrypt_all(args: argparse.Namespace) -> None:
    pw = get_password(args.password)
    count = 0
    for path in target_data_files():
        obj = json.loads(path.read_text(encoding="utf-8"))
        if not is_encrypted_envelope(obj):
            continue
        dec = decrypt_json_obj(obj, pw)
        path.write_text(json.dumps(dec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        count += 1
    print(f"✓ 복호화 완료: {count}개 데이터 파일")


def cmd_decrypt_active(args: argparse.Namespace) -> None:
    pw = get_password(args.password)
    months_back = int(getattr(args, "months", 2) or 2)
    count = 0
    for path in active_data_files(months_back=months_back):
        obj = json.loads(path.read_text(encoding="utf-8"))
        if not is_encrypted_envelope(obj):
            continue
        dec = decrypt_json_obj(obj, pw)
        path.write_text(json.dumps(dec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        count += 1
    print(f"✓ 활성 데이터 복호화 완료: {count}개 파일 (과거 개별 글 파일은 암호화 상태 유지)")


def cmd_verify(args: argparse.Namespace) -> None:
    pw = get_password(args.password)
    if not VAULT_MARKER.exists():
        print("data/vault.json 파일이 없습니다.", file=sys.stderr)
        sys.exit(1)
    marker = json.loads(VAULT_MARKER.read_text(encoding="utf-8"))
    dec = decrypt_json_obj(marker, pw)
    if dec.get("ok") is True:
        print("✓ 비밀번호 검증 성공")
    else:
        sys.exit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description="대시보드 데이터 암호화 금고 도구")
    sub = parser.add_subparsers(dest="command", required=True)

    for name, fn in (
        ("encrypt-all", cmd_encrypt_all),
        ("decrypt-all", cmd_decrypt_all),
        ("decrypt-active", cmd_decrypt_active),
        ("verify", cmd_verify),
    ):
        p = sub.add_parser(name)
        p.add_argument("--password", default=None)
        if name == "decrypt-active":
            p.add_argument("--months", type=int, default=2)
        p.set_defaults(func=fn)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
